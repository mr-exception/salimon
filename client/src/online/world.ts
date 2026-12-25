import publication from '../../../core/src/world/publications/starter-zone-s000007-v4.json' with { type: 'json' }
import motion from '../../../core/src/world/publications/starter-zone-s000007-motion-v4.json' with { type: 'json' }
import type { FlightStatus, VisibleEntity, VisibleSnapshot } from '../../../core/src/gameplay-network/protocol.ts'
import type { Vec3 } from '../math.ts'
import { minus, plus } from '../../../core/src/movement/step.ts'
import { SCOUT_ENTRY_REACH_M, SCOUT_POINTS, type Point2 } from '../../../core/src/movement/scout-geometry.ts'

/** The world this build can draw and predict. Any other catalog needs another build. */
export const onlineCatalog = {
  revision: publication.revision,
  groundFrame: 'planet:' + publication.starter.regionId,
  /** Core stops walking one centimetre inside the authored flat ground. */
  walkLimitM: publication.terrain.landing_cap_radius_meters - .01,
} as const

/** The planet of the landing zone, as Core flies ships around it. */
export const homePlanet = { radiusM: publication.physical.radius_meters, muM3PerS2: 6.67430e-11 * motion.planet_mass_kg } as const

/** A spot in its own support: a Scout, or the ground around the zone centre. */
export interface Place {
  readonly shipId: string | null
  readonly point: Point2
}

export interface OnlineCharacter {
  readonly id: string
  readonly place: Place
  readonly posture: NonNullable<VisibleEntity['posture']>
  /** On the ground only: from the planet's centre, in the axes of the ground. */
  readonly positionM?: Vec3
}

export interface OnlineFlight {
  readonly status: FlightStatus
  /** Height above the planet's mean radius. */
  readonly altitudeM: number
  readonly speedMps: number
  /** From the planet's centre, in the axes of the ground. The planet does not turn. */
  readonly positionM: Vec3
  readonly velocityMps: Vec3
  /** Where the bow points, in the same axes. */
  readonly heading: Vec3
}

export interface OnlineScout {
  readonly id: string
  /** Its origin on the ground, or null while it is away from its site. */
  readonly at: Point2 | null
  readonly closed: boolean
  /** Present while it is away from its site. */
  readonly flight?: OnlineFlight
}

/** The Scout that the character is in, as far as its panels need it. */
export interface AboardScout extends Pick<OnlineScout, 'at' | 'closed' | 'flight'> {
  readonly owned: boolean
  readonly posture: OnlineCharacter['posture']
}

export interface OnlineObject {
  readonly id: string
  readonly place: Place
  readonly deposit?: VisibleEntity['deposit']
  /** A field marker. Nothing public tells whose it is. */
  readonly marker?: true
}

/** One authoritative snapshot in the axes of the overhead view. A landed Scout's bow points up. */
export interface OnlineView {
  readonly tick: number
  readonly characters: ReadonlyMap<string, OnlineCharacter>
  readonly scouts: ReadonlyMap<string, OnlineScout>
  readonly objects: ReadonlyMap<string, OnlineObject>
  readonly self?: NonNullable<VisibleSnapshot['self']>
}

/** Where something is drawn. Ground and landed Scouts share one space. A Scout in flight is its own. */
export interface Spot {
  readonly space: string
  readonly point: Point2
}
export const GROUND = 'ground'

function planar({ position: { cells, offsets } }: VisibleEntity): Point2 {
  if (cells.some(cell => cell !== '0')) throw Error('Unsupported snapshot position')
  return [Number(offsets[0]), Number(offsets[2])]
}

function flying({ position: { cells, offsets }, flight }: VisibleEntity): OnlineFlight | undefined {
  if (!flight) return
  if (cells.some(cell => cell !== '0')) throw Error('Unsupported flight position')
  const [x, y, z] = offsets
  const positionM: Vec3 = [Number(x), Number(y), Number(z)]
  return { status: flight.status, speedMps: Math.hypot(...flight.velocity), positionM, velocityMps: flight.velocity, heading: flight.heading,
    altitudeM: Math.max(0, Math.hypot(...positionM) - publication.physical.radius_meters) }
}

/** The Scout around the player's own character. `ownedId` is the ship that Core assigned to it. */
export function aboardScout({ self, characters, scouts }: OnlineView, ownedId: string | undefined): AboardScout | undefined {
  const own = self && characters.get(self.characterId)
  const scout = own && own.place.shipId !== null ? scouts.get(own.place.shipId) : undefined
  return scout && { at: scout.at, closed: scout.closed, ...(scout.flight && { flight: scout.flight }), owned: scout.id === ownedId, posture: own!.posture }
}

/** Read a decoded snapshot. Throws when this build cannot represent it. */
export function readSnapshot({ tick, catalogRevision, entities, self }: VisibleSnapshot): OnlineView {
  if (catalogRevision !== onlineCatalog.revision) throw Error('Unsupported world catalog')
  const scouts = new Map<string, OnlineScout>()
  const characters = new Map<string, OnlineCharacter>()
  const objects = new Map<string, OnlineObject>()
  for (const entity of entities) {
    if (entity.kind !== 'ship') continue
    if (!entity.flight && entity.position.frameId !== onlineCatalog.groundFrame) throw Error('Unsupported ship frame')
    const flight = flying(entity)
    scouts.set(entity.id, { id: entity.id, at: flight ? null : planar(entity), closed: entity.door === 'closed', ...(flight && { flight }) })
  }
  const placed = (entity: VisibleEntity): Place => {
    const { frameId } = entity.position
    const shipId = frameId.startsWith('ship:') ? frameId.slice(5) : null
    if (shipId === null ? frameId !== onlineCatalog.groundFrame : !scouts.has(shipId)) throw Error('Unsupported snapshot frame')
    return { shipId, point: planar(entity) }
  }
  for (const entity of entities) {
    const { id, kind, posture = 'standing', deposit, marker } = entity
    if (kind === 'character') {
      const place = placed(entity), [x, y, z] = entity.position.offsets
      characters.set(id, { id, place, posture, ...(place.shipId === null && { positionM: [Number(x), Number(y), Number(z)] as const }) })
    }
    else if (kind === 'object') objects.set(id, { id, place: placed(entity), ...(deposit && { deposit }), ...(marker && { marker }) })
  }
  if (self && !characters.has(self.characterId)) throw Error('Snapshot does not show its own character')
  return { tick: Number(tick), characters, scouts, objects, ...(self && { self }) }
}

/** Resolve a place for drawing, or nothing when its Scout is not in view. */
export function spotOf({ shipId, point }: Place, scouts: OnlineView['scouts']): Spot | undefined {
  if (shipId === null) return { space: GROUND, point }
  const scout = scouts.get(shipId)
  return scout && (scout.at ? { space: GROUND, point: plus(scout.at, point) } : { space: shipId, point })
}

/** The visible Scout floor. Its aft end is the entry door. */
const deck = { halfWidthM: 2.6, bowM: -6.49 } as const

/** The place under a drawn spot, for walking there. */
export function placeAt({ space, point }: Spot, scouts: OnlineView['scouts']): Place {
  if (space !== GROUND) return { shipId: space, point }
  for (const { id, at } of scouts.values()) {
    if (!at) continue
    const [x, y] = minus(point, at)
    if (Math.abs(x) <= deck.halfWidthM && y >= deck.bowM && y < SCOUT_POINTS.entry[1]) return { shipId: id, point: [x, y] }
  }
  return { shipId: null, point }
}

/** The landed Scout whose aft door is in reach. Core checks again before the door moves. */
export function doorInReach({ space, point }: Spot, scouts: OnlineView['scouts']): OnlineScout | undefined {
  if (space !== GROUND) return
  return [...scouts.values()].find(({ at }) =>
    at && Math.hypot(...minus(point, plus(at, SCOUT_POINTS.entry))) <= SCOUT_ENTRY_REACH_M)
}

/** Whether a spot lies at the end of the ground where Core lets a character walk. */
export const atEdge = ({ space, point }: Spot) => space === GROUND && Math.hypot(...point) > onlineCatalog.walkLimitM - .3
