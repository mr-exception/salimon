import type { FlightStatus, ScannerContact, VisibleEntity, VisibleSnapshot } from '../../../core/src/gameplay-network/protocol.ts'
import { dot, sub, type Vec3 } from '../math.ts'
import { beyondHall, mooringAt } from '../../../core/src/movement/hall.ts'
import { DOCKED, facesBack, into, minus, outOf, type Placing } from '../../../core/src/movement/step.ts'
import type { GroundChart } from '../../../core/src/world/ground.ts'
import { SCOUT_ENTRY_REACH_M, SCOUT_POINTS, SCOUT_PORT_M, type Point2 } from '../../../core/src/movement/scout-geometry.ts'
import type { Partner } from './panelServer.ts'
import { worldOf, type PublishedWorld } from './worlds.ts'

/** The frame of points on a chart, for commands. */
export const groundFrameOf = ({ groundFrame }: PublishedWorld, { id }: GroundChart) => groundFrame + (id && ':' + id)
/** A chart serves this far from its own spot. Neighbours differ by a small turn, so a change is rare. */
const chartServesM = 2_500

/** A spot in its own support: a Scout, a wreck or the station, or the ground in the axes of the view's chart. */
export interface Place {
  /** The Scout, wreck or station. */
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
  /** The Scout or wreck that it is docked to. */
  readonly dockedTo?: string
  /** The port of the station that is kept for it. It holds the Scout while that is docked to no other one. */
  readonly port?: string
  /** How it turns, in rad/s. */
  readonly spin?: Vec3
}

export interface OnlineScout {
  readonly id: string
  /** Where it is drawn. The ground and all landed Scouts share one space. A Scout in flight is its own, two docked
   * ones share the space and the axes of the one whose ID comes first, and all that are docked with the station share its deck. */
  readonly space: string
  /** Its origin in that space. */
  readonly at: Point2
  /** Quarter turns of its own axes in that space. */
  readonly turned?: Placing['turned']
  /** Where it stands or flies, from the planet's centre. */
  readonly positionM: Vec3
  readonly closed: boolean
  /** The utility locker, once someone planned it. Only a built one is solid. */
  readonly locker?: 'planned' | 'built'
  /** Present while it is away from its site. A wreck has it while it circles the planet. */
  readonly flight?: OnlineFlight
  /** What is left of a crashed or abandoned Scout. Its walls stand, its aft door is gone and nothing in it works. */
  readonly wreck?: true
}

/** A ship, wreck or station as the scanner last found it. */
export interface OnlineContact extends ScannerContact {
  readonly id: string
  /** From the planet's centre, at the time of that pulse. */
  readonly positionM: Vec3
  readonly ageS: number
}

/** What the scanner shows to the owner in the pilot seat. */
export interface OnlineScanner extends NonNullable<NonNullable<VisibleSnapshot['self']>['scanner']> {
  /** Nearest first. */
  readonly contacts: readonly OnlineContact[]
}

/** The Scout that the character is in, as far as its panels need it. */
export interface AboardScout extends Pick<OnlineScout, 'positionM' | 'closed' | 'flight'> {
  /** The planet where it is. */
  readonly world: PublishedWorld
  readonly owned: boolean
  /** Other Scouts and wrecks in flight that are close enough to see. Absent when there are none. */
  readonly beside?: readonly OnlineScout[]
  readonly scanner?: OnlineScanner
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
  /** Core's time of this tick, in seconds after the reference moment of the published motion. */
  readonly epochS: number
  /** The planet on which Core shows all of this. */
  readonly world: PublishedWorld
  /** The axes of the ground in this view. */
  readonly chart: GroundChart
  readonly characters: ReadonlyMap<string, OnlineCharacter>
  /** Wrecks are among them, because people walk around and into them in the same way. */
  readonly scouts: ReadonlyMap<string, OnlineScout>
  readonly objects: ReadonlyMap<string, OnlineObject>
  readonly contacts: readonly OnlineContact[]
  readonly self?: NonNullable<VisibleSnapshot['self']>
}

/** What tells where a place is drawn. */
type Surroundings = Pick<OnlineView, 'world' | 'scouts'>

/** Where something is drawn. */
export interface Spot {
  readonly space: string
  readonly point: Point2
}
export const GROUND = 'ground'

/** The ports of the station that hold a Scout in view. */
export const dockedPorts = ({ world, scouts }: Surroundings) =>
  [...scouts.values()].flatMap(({ space, flight }) => space === world.station?.id && flight?.port !== undefined ? [flight.port] : [])

function offsetsOf({ position: { cells, offsets: [x, y, z] } }: VisibleEntity): Vec3 {
  if (cells.some(cell => cell !== '0')) throw Error('Unsupported snapshot position')
  return [Number(x), Number(y), Number(z)]
}

function flying({ flight }: VisibleEntity, positionM: Vec3, { planet }: PublishedWorld): OnlineFlight | undefined {
  return flight && { status: flight.status, speedMps: Math.hypot(...flight.velocity), positionM, velocityMps: flight.velocity, heading: flight.heading,
    ...(flight.dockedTo !== undefined && { dockedTo: flight.dockedTo }), ...(flight.port !== undefined && { port: flight.port }), ...(flight.spin && { spin: flight.spin }), altitudeM: Math.max(0, Math.hypot(...positionM) - planet.radiusM) }
}

/** The chart for a view around `positionM`. The earlier one stays while it serves, so that nothing jumps. Core steers
 * by the chart where the character is, and at a few lines on the planet the axes of the ground turn. */
function chartFor({ ground }: PublishedWorld, positionM: Vec3, earlier: GroundChart | undefined): GroundChart {
  const here = ground.chartAt(positionM), point = earlier && ground.pointOn(earlier, positionM)
  return point && Math.hypot(...point) < chartServesM && dot(earlier.right, here.right) > .99 ? earlier : here
}

/** The working Scout around the player's own character. `ownedId` is the ship that Core assigned to it. */
export function aboardScout({ world, self, characters, scouts, contacts }: OnlineView, ownedId: string | undefined): AboardScout | undefined {
  const own = self && characters.get(self.characterId)
  const scout = own && own.place.shipId !== null ? scouts.get(own.place.shipId) : undefined
  const beside = scout?.flight ? [...scouts.values()].filter(other => other !== scout && other.flight) : []
  return scout?.wreck ? undefined : scout && { world, positionM: scout.positionM, closed: scout.closed, ...(scout.flight && { flight: scout.flight }), owned: scout.id === ownedId,
    ...(beside.length && { beside }),
    ...(self?.scanner && { scanner: { ...self.scanner, contacts } }), posture: own!.posture }
}

/** Where the characters are that Core lets the player trade with. */
export function partnersOf(view: OnlineView): readonly Partner[] {
  const { self, characters } = view
  const spot = (id: string) => { const place = characters.get(id)?.place; return place && spotOf(place, view) }
  const own = self && spot(self.characterId)
  return own ? (self.partners ?? []).flatMap(id => {
    const other = spot(id)
    return other ? [{ id, direction: minus(other.point, own.point) }] : []
  }) : []
}

/** The Scout or wreck that the Scout is docked to, or else the closest one. */
export function besideScout({ positionM, flight, beside = [] }: Pick<AboardScout, 'positionM' | 'flight' | 'beside'>): OnlineScout | undefined {
  const awayM = (other: OnlineScout) => Math.hypot(...sub(other.positionM, positionM))
  return beside.find(({ id }) => id === flight?.dockedTo) ?? [...beside].sort((a, b) => awayM(a) - awayM(b))[0]
}

/** Read a decoded snapshot. Throws when this build cannot represent it. `before` is the view before it. */
export function readSnapshot({ tick, epochS, catalogRevision, entities, self }: VisibleSnapshot, before?: Pick<OnlineView, 'world' | 'chart'>): OnlineView {
  const world = worldOf(catalogRevision)
  if (!world) throw Error('Unsupported world catalog')
  const { ground, groundFrame, planet, station } = world
  // The axes of another planet say nothing here.
  const earlier = before?.world === world ? before.chart : undefined
  const ships = new Map(entities.filter(({ kind, wreck }) => kind === 'ship' || wreck).map(entity => [entity.id, entity]))
  const shipOf = ({ position: { frameId } }: VisibleEntity) => /^(ship|wreck|station):/.test(frameId) ? frameId.slice(frameId.indexOf(':') + 1) : null
  const own = self && entities.find(({ id, kind }) => kind === 'character' && id === self.characterId)
  if (self && !own) throw Error('Snapshot does not show its own character')
  const around = own && (ships.get(shipOf(own) ?? '') ?? own)
  // Nobody walks on the ground from a ship in flight or from the station, so the view keeps the chart of the takeoff.
  const onStation = own !== undefined && shipOf(own) === station?.id
  const chart = (around?.flight || onStation) && earlier ? earlier : chartFor(world, around && !onStation ? offsetsOf(around) : [0, planet.radiusM, 0], earlier)

  const scouts = new Map<string, OnlineScout>()
  const characters = new Map<string, OnlineCharacter>()
  const objects = new Map<string, OnlineObject>()
  const contacts: OnlineContact[] = []
  for (const entity of ships.values()) {
    if (!entity.flight && entity.position.frameId !== groundFrame) throw Error('Unsupported ship frame')
    const positionM = offsetsOf(entity), flight = flying(entity, positionM, world), moored = flight?.status === 'docked' && flight.port !== undefined
    if (moored && !station) throw Error('Unsupported station')
    const placing: Placing | undefined = moored ? mooringAt(station!, flight.port!) : flight && facesBack(entity.id, flight.dockedTo) ? DOCKED : undefined
    const at = placing?.at ?? (flight ? [0, 0] as const : ground.pointOn(chart, positionM))
    const space = moored ? station!.id : placing ? flight!.dockedTo! : flight ? entity.id : GROUND
    // What stands beyond the chart is far out of sight.
    if (at !== undefined) scouts.set(entity.id, { id: entity.id, space, at, ...(placing?.turned && { turned: placing.turned }), positionM,
      // The opening of a wreck has no door, but alone in space it leads nowhere.
      closed: entity.wreck ? !!flight && flight.dockedTo === undefined : entity.door === 'closed',
      ...(entity.locker && { locker: entity.locker }), ...(flight && { flight }), ...(entity.wreck && { wreck: true }) })
  }
  const placed = (entity: VisibleEntity): Place | undefined => {
    const shipId = shipOf(entity), offsets = offsetsOf(entity)
    if (shipId === null ? entity.position.frameId !== groundFrame : shipId !== station?.id && !ships.has(shipId)) throw Error('Unsupported snapshot frame')
    const point: Point2 | undefined = shipId === null ? ground.pointOn(chart, offsets) : scouts.has(shipId) || shipId === station?.id ? [offsets[0], offsets[2]] : undefined
    return point && { shipId, point }
  }
  for (const entity of entities) {
    const { id, kind, posture = 'standing', deposit, marker, wreck, contact, revision } = entity
    if (contact?.as === 'station' && !station) throw Error('Unsupported station')
    if (contact) contacts.push({ ...contact, id, positionM: offsetsOf(entity), ageS: (Number(tick) - Number(revision)) / 60 })
    const place = kind === 'character' || kind === 'object' && !wreck ? placed(entity) : undefined
    if (!place) continue
    if (kind === 'character') characters.set(id, { id, place, posture, ...(place.shipId === null && { positionM: offsetsOf(entity) }) })
    else objects.set(id, { id, place, ...(deposit && { deposit }), ...(marker && { marker }) })
  }
  return { tick: Number(tick), epochS, world, chart, characters, scouts, objects, contacts, ...(self && { self }) }
}

/** Resolve a place for drawing, or nothing when its Scout is not in view. */
export function spotOf({ shipId, point }: Place, { world, scouts }: Surroundings): Spot | undefined {
  if (shipId === null) return { space: GROUND, point }
  if (shipId === world.station?.id) return { space: shipId, point }
  const scout = scouts.get(shipId)
  return scout && { space: scout.space, point: outOf(scout, point) }
}

/** The visible Scout floor. Its aft end is the entry door. */
const deck = { halfWidthM: 2.6, bowM: -6.49 } as const

/** The place under a drawn spot, for walking there. */
export function placeAt({ space, point }: Spot, { world: { station }, scouts }: Surroundings): Place {
  if (station && space === station.id) {
    const scout = [...scouts.values()].find(scout => scout.space === space && into(scout, point)[1] < SCOUT_PORT_M && beyondHall(station, [scout.flight!.port!])(point) <= 0)
    return scout ? { shipId: scout.id, point: into(scout, point) } : { shipId: station.id, point }
  }
  if (space !== GROUND) {
    const other = point[1] > SCOUT_PORT_M ? [...scouts.values()].find(scout => scout.space === space && scout.turned) : undefined
    return other ? { shipId: other.id, point: into(other, point) } : { shipId: space, point }
  }
  for (const scout of scouts.values()) {
    if (scout.space !== GROUND) continue
    const { id } = scout, [x, y] = into(scout, point)
    if (Math.abs(x) <= deck.halfWidthM && y >= deck.bowM && y < SCOUT_POINTS.entry[1]) return { shipId: id, point: [x, y] }
  }
  return { shipId: null, point }
}

/** The frame of a place, for commands. */
export function frameOf({ shipId }: Place, { world, chart, scouts }: Pick<OnlineView, 'world' | 'chart' | 'scouts'>) {
  return shipId === null ? groundFrameOf(world, chart) : (shipId === world.station?.id ? 'station:' : scouts.get(shipId)?.wreck ? 'wreck:' : 'ship:') + shipId
}

/** Where the turns of a planned walk are drawn, or nothing when this view does not show their frame. */
export function wayOf(view: OnlineView): { readonly space: string; readonly points: readonly Point2[] } | undefined {
  const { self, chart, world: { ground, groundFrame: zone } } = view
  if (!self?.way) return
  const { frameId, points } = self.way
  const axes = frameId === zone ? ground.chartOf('') : frameId.startsWith(zone + ':') ? ground.chartOf(frameId.slice(zone.length + 1)) : undefined
  const spots = points.map(point => {
    if (!axes) return spotOf({ shipId: frameId.slice(frameId.indexOf(':') + 1), point }, view)
    const there = axes.id === chart.id ? point : ground.pointOn(chart, ground.directionOf(axes, point))
    return there && { space: GROUND, point: there }
  })
  const space = spots[0]?.space
  return space !== undefined && spots.every(spot => spot?.space === space) ? { space, points: spots.map(spot => spot!.point) } : undefined
}

/** Metres to the aft door of a Scout in the same space. */
export const doorAwayM = (scout: OnlineScout, { point }: Spot) => {
  const [x, y] = into(scout, point), [doorX, doorY] = SCOUT_POINTS.entry
  return Math.hypot(x - doorX, y - doorY)
}
/** The Scouts whose aft door is in reach, nearest first. In flight only docked ones have a door that leads somewhere, and the
 * other door is reached through one's own. Core checks again before a door moves. */
export function doorsInReach(spot: Spot, view: Surroundings): readonly OnlineScout[] {
  const { world, scouts } = view, aboard = spot.space === GROUND ? undefined : scouts.get(placeAt(spot, view).shipId!)
  return [...scouts.values()].filter(scout => scout.space === spot.space && !scout.wreck && doorAwayM(scout, spot) <= SCOUT_ENTRY_REACH_M &&
    (!scout.flight || scout.space === world.station?.id || scout.flight.dockedTo !== undefined && (scout === aboard || !aboard?.closed)))
    .sort((a, b) => doorAwayM(a, spot) - doorAwayM(b, spot))
}

/** Whether a spot lies at the end of the ground where Core lets a character walk. */
export const atEdge = ({ space, point }: Spot, { world: { ground }, chart }: Pick<OnlineView, 'world' | 'chart'>) => space === GROUND && ground.beyondWalking(chart, point)(point) > -.3
