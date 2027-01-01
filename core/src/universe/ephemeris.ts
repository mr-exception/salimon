import { add, cross, scale, sub as subtract, type Vec3 } from '../world/vector'
import { galactocentric } from './astrometry'
import { galacticPosition, translated, type GalacticPosition } from './coordinates'
import { galacticPull, localCircle, metresFromCentre } from './potential'
import { isEpoch, type CatalogRecord, type Epoch, type GalacticState, type Orbit, type Rotation } from './records'

/** The place of something at this time does not follow from what is known. Nobody may assume one, least of all that the way is free. */
export class UnknownMotion extends Error {
  constructor(readonly body: string, readonly reason: 'not_in_system' | 'no_orbit' | 'no_velocity' | 'outside_validity' | 'outside_ephemeris') { super(`Unknown motion of ${body}: ${reason}`) }
}

const daySeconds = 86_400, turn = 2 * Math.PI
/** Systems are followed for a thousand years to both sides of their epoch, and orbits as well. */
export const validityDays = 365_250

interface Elapsed { readonly days: number; readonly seconds: number }
function elapsed(epoch: Epoch, from: Epoch, body: string): Elapsed {
  if (!isEpoch(epoch)) throw RangeError('Invalid epoch')
  const days = epoch.day - from.day
  if (Math.abs(days) > validityDays) throw new UnknownMotion(body, 'outside_validity')
  // The day stays whole, so that a thousand years do not cost a part of a second.
  return { days, seconds: (epoch.nanos - from.nanos) / 1e9 }
}
/** The part of a turn since the epoch. The remainder of whole seconds is exact. */
function turned({ days, seconds }: Elapsed, periodS: number) {
  const part = ((days * daySeconds) % periodS + seconds) / periodS
  return part - Math.floor(part)
}

export interface Motion { readonly positionM: Vec3; readonly velocityMps: Vec3 }

/** Mean to eccentric anomaly. It converges for every ellipse, because it starts on the side where the function bends towards the solution. */
function eccentricAnomaly(mean: number, eccentricity: number) {
  const within = mean > Math.PI ? mean - turn : mean
  let value = eccentricity < 0.8 ? within : Math.sign(within || 1) * Math.PI
  for (let step = 0; step < 50; step++) {
    const error = value - eccentricity * Math.sin(value) - within, next = value - error / (1 - eccentricity * Math.cos(value))
    if (Math.abs(next - value) < 1e-15 * Math.max(1, Math.abs(value))) return next
    value = next
  }
  return value
}
export function orbitAt(orbit: Orbit, epoch: Epoch, body: string): Motion {
  const { semiMajorAxisM: a, eccentricity: e, periodS, meanAnomalyRad, axes: [across, along] } = orbit
  const phase = meanAnomalyRad / turn + turned(elapsed(epoch, orbit.epoch, body), periodS), angle = eccentricAnomaly((phase - Math.floor(phase)) * turn, e)
  const sine = Math.sin(angle), cosine = Math.cos(angle), flat = Math.sqrt(1 - e * e), rate = turn / periodS / (1 - e * cosine)
  return { positionM: add(scale(across, a * (cosine - e)), scale(along, a * flat * sine)), velocityMps: add(scale(across, -a * rate * sine), scale(along, a * flat * rate * cosine)) }
}

/** How a body stands at one time: its axis, the direction of its first meridian, and its spin. */
export function rotationAt(rotation: Rotation, epoch: Epoch, body: string) {
  const { axis, reference, periodS } = rotation, angle = turn * turned(elapsed(epoch, rotation.epoch, body), periodS)
  return { axis, meridian: add(scale(reference, Math.cos(angle)), scale(cross(axis, reference), Math.sin(angle))), spinRadPerS: scale(axis, turn / periodS) }
}

/** Way at a constant speed. Whole days and the speed are split, so that the product of both loses nothing. */
function drift(place: GalacticPosition, velocityMps: Vec3, { days, seconds }: Elapsed) {
  const perDay = scale(velocityMps, daySeconds), coarse = perDay.map(value => Math.round(value / 1024) * 1024) as unknown as Vec3
  const fine = subtract(perDay, coarse), moved = translated(place, scale(coarse, days))
  return translated(moved, add(scale(fine, days), scale(velocityMps, seconds)))
}

export interface GalacticPoint { readonly position: GalacticPosition; readonly velocityMps: Vec3 | null; readonly accelerationMps2: Vec3; readonly errorM: number | null }
/** The way of a system through the galaxy. Its path bends by the pull at its epoch, which is enough for the time that is allowed. */
export function galacticMotion(state: GalacticState, body: string) {
  const place = metresFromCentre(state.position)
  // Close to the black hole and far outside nobody can say how a system moves.
  let pull: Vec3 | null = null
  try { pull = galacticPull(place) } catch { /* Asking for its motion says so. */ }
  if (!pull) return { assumed: false, at(): GalacticPoint { throw new UnknownMotion(body, 'outside_validity') } }
  const measured = state.basis === 'observed' || state.basis === 'inferred'
  // A fictional system without a velocity moves with its neighbourhood. For a real one that would be an invention.
  const velocity = state.velocityMps ?? (measured ? null : localCircle(place))
  const distance = Math.hypot(...place), rate = Math.hypot(...velocity ?? localCircle(place)) / distance
  return {
    assumed: state.velocityMps === null,
    at(epoch: Epoch): GalacticPoint {
      const since = elapsed(epoch, state.epoch, body), t = since.days * daySeconds + since.seconds
      if (!velocity) {
        if (since.days === 0 && since.seconds === 0) return { position: state.position, velocityMps: null, accelerationMps2: pull, errorM: state.errorM }
        throw new UnknownMotion(body, 'no_velocity')
      }
      const position = translated(drift(state.position, velocity, since), scale(pull, t * t / 2))
      // The first term that is left out: how the pull turns and changes along the way. The factor covers the faster change across the disc.
      const errorM = 10 * Math.hypot(...pull) * rate * Math.abs(t) ** 3 / 6
      return { position, velocityMps: add(velocity, scale(pull, t)), accelerationMps2: pull, errorM: errorM + (state.errorM ?? 0) }
    },
  }
}

/** Exact places and speeds of one body in metres from the barycentre of the Solar System. Nothing is known outside of these samples. */
export interface EphemerisDocument {
  readonly schema: 1
  readonly kind: 'ephemeris'
  readonly body: string
  readonly center: 'solar-system-barycentre'
  readonly frame: 'icrf'
  /** Never more than 2 ms from terrestrial time, and used as such. */
  readonly scale: 'tdb'
  /** The model of JPL, such as DE441. */
  readonly model: string
  readonly startJd: number
  readonly stepS: number
  readonly states: readonly (readonly [x: number, y: number, z: number, vx: number, vy: number, vz: number])[]
}

/** Measured states between two samples, by the cubic that has the place and the speed of both. */
export function openEphemeris(document: EphemerisDocument) {
  const { schema, kind, frame, scale: time, center, startJd, stepS, states, body } = document
  if (schema !== 1 || kind !== 'ephemeris' || frame !== 'icrf' || time !== 'tdb' || center !== 'solar-system-barycentre' || !(stepS > 0) || states.length < 2) throw Error('Unknown ephemeris document')
  const startDay = startJd - 2_440_587.5
  return {
    body,
    /** The farthest and fastest sample, with room for the curve between two of them. */
    reach: { farM: 1.1 * Math.max(...states.map(([x, y, z]) => Math.hypot(x, y, z))), fastMps: 1.5 * Math.max(...states.map(([, , , x, y, z]) => Math.hypot(x, y, z))) },
    fromDay: startDay, toDay: startDay + stepS * (states.length - 1) / daySeconds,
    at({ day, nanos }: Epoch): Motion {
      const at = ((day - startDay) * daySeconds + nanos / 1e9) / stepS, index = Math.min(Math.floor(at), states.length - 2)
      if (!(at >= 0 && at <= states.length - 1)) throw new UnknownMotion(body, 'outside_ephemeris')
      const [x0, y0, z0, vx0, vy0, vz0] = states[index]!, [x1, y1, z1, vx1, vy1, vz1] = states[index + 1]!, s = at - index
      const place = (p0: number, p1: number, v0: number, v1: number) => p0 + s * (stepS * v0 + s * (3 * (p1 - p0) - stepS * (2 * v0 + v1) + s * (2 * (p0 - p1) + stepS * (v0 + v1))))
      const speed = (p0: number, p1: number, v0: number, v1: number) => v0 + s * (2 * (3 * (p1 - p0) / stepS - 2 * v0 - v1) + s * 3 * (2 * (p0 - p1) / stepS + v0 + v1))
      return { positionM: galactocentric([place(x0, x1, vx0, vx1), place(y0, y1, vy0, vy1), place(z0, z1, vz0, vz1)]), velocityMps: galactocentric([speed(x0, x1, vx0, vx1), speed(y0, y1, vy0, vy1), speed(z0, z1, vz0, vz1)]) }
    },
  }
}
export type OpenEphemeris = ReturnType<typeof openEphemeris>

const still: Motion = { positionM: [0, 0, 0], velocityMps: [0, 0, 0] }

/** One system with everything that moves in it. Nothing here remembers a time, so the same time always gives the same answer. */
export function systemMotion(records: readonly CatalogRecord[], ephemerides: readonly OpenEphemeris[] = []) {
  const bodies = new Map(records.map(record => [record.id, record])), system = records.find(({ kind }) => kind === 'system')
  if (!system?.state) throw Error('A system needs its place')
  const galactic = galacticMotion(system.state, system.id), measured = new Map<string, OpenEphemeris[]>()
  for (const ephemeris of ephemerides) measured.set(ephemeris.body, [...measured.get(ephemeris.body) ?? [], ephemeris])

  /** From the centre of the system, where that is measured. */
  function sampled(id: string, epoch: Epoch): Motion | null {
    const known = measured.get(id)
    if (!known) return null
    const day = epoch.day + epoch.nanos / 86_400e9, found = known.find(({ fromDay, toDay }) => day >= fromDay && day <= toDay)
    if (!found) throw new UnknownMotion(id, 'outside_ephemeris')
    return found.at(epoch)
  }
  function parentOf(id: string) {
    const record = bodies.get(id)
    if (!record) throw new UnknownMotion(id, 'not_in_system')
    return record.parentId
  }
  /** From the centre of what a body goes around. */
  function fromParent(id: string, epoch: Epoch): Motion {
    const parentId = parentOf(id), record = bodies.get(id)!
    if (parentId === null) return still
    const own = sampled(id, epoch)
    if (own) {
      const other = parentId === system!.id ? still : sampled(parentId, epoch)
      if (!other) throw new UnknownMotion(parentId, 'no_orbit')
      return { positionM: subtract(own.positionM, other.positionM), velocityMps: subtract(own.velocityMps, other.velocityMps) }
    }
    if (record.orbit) return orbitAt(record.orbit, epoch, id)
    // A star alone is the centre of its system. Everything else without an orbit could be anywhere around its parent.
    if (record.kind === 'star' && records.filter(({ kind }) => kind === 'star').length === 1) return still
    throw new UnknownMotion(id, 'no_orbit')
  }
  function ancestry(id: string) {
    const chain = [id]
    for (let next = parentOf(id); next !== null; next = parentOf(next)) {
      if (chain.length > 8) throw Error('Catalog parents form a circle')
      chain.push(next)
    }
    return chain
  }
  /** From one body to another. Only the part that they do not share is added, so a moon keeps its precision far away from the star. */
  function between(to: string, from: string, epoch: Epoch): Motion {
    const a = ancestry(to), b = ancestry(from), shared = a.find(id => b.includes(id))!
    const sum = (chain: readonly string[]) => chain.slice(0, chain.indexOf(shared)).map(id => fromParent(id, epoch)).reduce((total, { positionM, velocityMps }) => ({ positionM: add(total.positionM, positionM), velocityMps: add(total.velocityMps, velocityMps) }), still)
    const first = sum(a), second = sum(b)
    return { positionM: subtract(first.positionM, second.positionM), velocityMps: subtract(first.velocityMps, second.velocityMps) }
  }

  return {
    id: system.id, records, between, assumedVelocity: galactic.assumed,
    galactic: galactic.at,
    /** How far and how fast measured motion goes. Null for a body without any. */
    reach(id: string) {
      const known = measured.get(id)?.map(({ reach }) => reach)
      return known ? { farM: Math.max(...known.map(({ farM }) => farM)), fastMps: Math.max(...known.map(({ fastMps }) => fastMps)) } : null
    },
    /** Place and speed in the galaxy. */
    at(id: string, epoch: Epoch): { readonly position: GalacticPosition; readonly velocityMps: Vec3; readonly errorM: number } {
      const local = between(id, system.id, epoch), whole = galactic.at(epoch)
      if (!whole.velocityMps) throw new UnknownMotion(system.id, 'no_velocity')
      const position = translated(whole.position, local.positionM)
      return { position: galacticPosition(position.cell, position.offsetM), velocityMps: add(whole.velocityMps, local.velocityMps), errorM: whole.errorM ?? 0 }
    },
    rotation(id: string, epoch: Epoch) {
      const rotation = bodies.get(id)?.rotation
      return rotation ? rotationAt(rotation, epoch, id) : null
    },
  }
}
export type SystemMotion = ReturnType<typeof systemMotion>
