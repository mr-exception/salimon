import { validMarkText } from './field-marks.ts'
import type { Vec3 } from '../world/vector.ts'

/** Most celestial bodies that one scanner remembers. The published system has far fewer. It bounds the checkpoint. */
export const MAX_CHART_BODIES = 256
/** Most routes in the journal of one character. */
export const MAX_ROUTES = 128

/** A celestial body as one paid pulse found it. */
export interface BodySighting {
  readonly id: string
  /** From the centre of the planet, in the planet's axes. */
  readonly positionM: Vec3
  readonly velocityMps?: Vec3
}

/** What a ship's scanner really measured of one celestial body. It is a sample of the past, never a current position. */
export interface Observation extends Omit<BodySighting, 'id'> {
  /** Tick of the first pulse that found it. Null when it was found before Core kept this, because nobody knows when. */
  readonly firstTick: string | null
  /** Tick of the latest pulse that found it, which measured the values here. */
  readonly lastTick: string
  /** Revision of the world publication that it was measured in. */
  readonly catalogRevision: string
}

/** What a ship's scanner found so far. */
export interface Scan {
  /** Tick of its latest successful pulse. */
  readonly pulsedAt: string
  /** Planets and stars that were ever in range. */
  readonly bodies: readonly string[]
  /** What was measured of them. A body that is only known from before Core kept this has no entry. */
  readonly observed?: Readonly<Record<string, Observation>>
}

/** One end of a saved route: a sampled place, and when it was measured. */
export interface RoutePoint {
  /** The celestial body there. Absent for the place of the character's own ship. */
  readonly bodyId?: string
  readonly positionM: Vec3
  readonly velocityMps?: Vec3
  readonly observedAtTick: string
}

/** A line that a player wrote down between two observed places. It is a note. It never flies a ship or unlocks anything. */
export interface ObservedRoute {
  readonly id: string
  readonly name: string
  readonly note: string
  /** The frame of both positions. */
  readonly frameId: string
  readonly catalogRevision: string
  readonly recordedAtTick: string
  readonly origin: RoutePoint
  readonly destination: RoutePoint
}

/** Add what one paid pulse found. Old values of what was out of range stay as they were. */
export function observe(before: Scan | undefined, found: readonly BodySighting[], tick: string, catalogRevision: string): Scan {
  const bodies = [...before?.bodies ?? []], observed = { ...before?.observed }
  for (const { id, positionM, velocityMps } of found) {
    const known = bodies.includes(id)
    if (!known && bodies.length >= MAX_CHART_BODIES) continue
    if (!known) bodies.push(id)
    const firstTick = known ? observed[id]?.firstTick ?? null : tick
    observed[id] = { firstTick, lastTick: tick, catalogRevision, positionM, ...(velocityMps && { velocityMps }) }
  }
  return { pulsedAt: tick, bodies, ...(Object.keys(observed).length && { observed }) }
}

const tickText = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(value)
const name = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 128
const vector = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Refuse stored scans that no pulse can have made. Scans from before observations are valid without them. */
export function requireScans(scans: unknown, through?: string): asserts scans is Readonly<Record<string, Scan>> {
  const valid = record(scans) && Object.values(scans).every(scan => {
    if (!record(scan) || !tickText(scan.pulsedAt) || through !== undefined && BigInt(scan.pulsedAt) > BigInt(through)) return false
    const { bodies, observed = {} } = scan, pulsedAt = BigInt(scan.pulsedAt)
    if (!Array.isArray(bodies) || bodies.length > MAX_CHART_BODIES || !bodies.every(name) || new Set(bodies).size !== bodies.length || !record(observed)) return false
    return Object.entries(observed).every(([id, seen]) => bodies.includes(id) && record(seen) && tickText(seen.lastTick) && BigInt(seen.lastTick) <= pulsedAt &&
      (seen.firstTick === null || tickText(seen.firstTick) && BigInt(seen.firstTick) <= BigInt(seen.lastTick)) &&
      name(seen.catalogRevision) && vector(seen.positionM) && (seen.velocityMps === undefined || vector(seen.velocityMps)))
  })
  if (!valid) throw Error('Invalid scanner history in the online region checkpoint')
}

export interface RouteRequest {
  readonly name: string
  readonly note: string
  readonly frameId: string
  /** An observed body, or null for the place of the character's own ship. */
  readonly originId: string | null
  readonly destinationId: string
}

/** Copy two observed places into a route. Everything in it comes from the scanner and the ship, never from the request. */
export function plotRoute({ name, note, frameId, originId, destinationId }: RouteRequest,
  { scan, shipM, tick, ...known }: { readonly scan: Scan | undefined; readonly shipM: Vec3; readonly tick: string; readonly frameId: string; readonly catalogRevision: string }): Omit<ObservedRoute, 'id'> {
  if (!validMarkText(name, note)) throw Error('Invalid route name or note')
  if (frameId !== known.frameId) throw Error('Unknown frame for a route')
  if (originId === destinationId) throw Error('A route needs two different places')
  function measured(bodyId: string): RoutePoint {
    const seen = scan?.observed && Object.hasOwn(scan.observed, bodyId) ? scan.observed[bodyId] : undefined
    if (!seen) throw Error('The scanner never measured this place')
    if (seen.catalogRevision !== known.catalogRevision) throw Error('This place was measured in another revision of the world')
    const { positionM, velocityMps, lastTick } = seen
    return { bodyId, positionM, ...(velocityMps && { velocityMps }), observedAtTick: lastTick }
  }
  const destination = measured(destinationId)
  return { name: name.trim() || 'Route', note: note.trim(), ...known, recordedAtTick: tick,
    origin: originId === null ? { positionM: shipM, observedAtTick: tick } : measured(originId), destination }
}
