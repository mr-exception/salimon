import publication from '../../../core/src/world/publications/starter-zone-s000007-v4.json' with { type: 'json' }
import motion from '../../../core/src/world/publications/starter-zone-s000007-motion-v4.json' with { type: 'json' }
import { add, cross, dot, length, normal, scale, sub, type Vec3 } from '../math.ts'
import type { VisibleObject, VisibleWorld } from '../worldView/model.ts'
import { selectSite, type Trajectory } from '../worldView/navigation.ts'
import { SCOUT_PORT_M } from '../../../core/src/movement/scout-geometry.ts'
import { ground, homePlanet, onlineCatalog, station, type AboardScout, type OnlineContact, type OnlineFlight, type OnlineScout } from './world.ts'

export const SHIP_ID = 'scout', PLANET_ID = 'planet', STAR_ID = 'star', STATION_ID = 'station'

const { radiusM, muM3PerS2 } = homePlanet
const { semi_major_axis_meters: orbitM, period_seconds: periodS } = motion
const [axisX, axisZ] = motion.axes as unknown as readonly [Vec3, Vec3, Vec3]
/** Core keeps the seed as a 64-bit integer. Only its upper half moves the ridges, and that part survives a JSON number. */
const ridges = { frequency: publication.terrain.ridge_frequency, phase: Math.floor(publication.terrain.seed / 2 ** 32) / 2 ** 32 }

const phaseAt = (epochS: number) => epochS / periodS * 2 * Math.PI
/** From the star to the planet, in the axes of the ground. */
const planetAt = (phase: number) => add(scale(axisX, orbitM * Math.cos(phase)), scale(axisZ, orbitM * Math.sin(phase)))

/** The part of `vector` that is square to `ahead`, or nothing when they point the same way. */
function square(vector: Vec3, ahead: Vec3): Vec3 | undefined {
  const rest = sub(vector, scale(ahead, dot(vector, ahead)))
  return length(rest) > 1e-3 ? normal(rest) : undefined
}

/** A landed Scout stands upright, with its bow along the axes of the ground. */
function standing(positionM: Vec3) {
  const { up, down } = ground.chartAt(positionM)
  return { velocityMps: [0, 0, 0] as Vec3, attitude: { ahead: scale(down, -1), up } }
}

function shipOf({ positionM, flight, wreck }: Pick<OnlineScout, 'positionM' | 'flight' | 'wreck'>, id = SHIP_ID, label = 'Your Scout'): VisibleObject {
  const { down } = ground.chartAt(positionM)
  const flying = flight && { velocityMps: flight.velocityMps,
    // The roof looks away from the planet. A climbing Scout has raised its bow, so its roof looks where its tail was.
    attitude: { ahead: flight.heading, up: square(normal(positionM), flight.heading) ?? square(down, flight.heading) ?? [1, 0, 0] as Vec3 } }
  return { id, label, kind: 'ship', radiusM: 8, positionM, ...flying ?? standing(positionM), ...(wreck && { wreck }) }
}

/** The last digits of its own identity tell a contact from others of its kind. */
export function contactName({ id, as, velocity }: Pick<OnlineContact, 'id' | 'as' | 'velocity'>) {
  if (as === 'station') return 'Station'
  const name = as === 'unknown' ? 'Unknown object' : as === 'wreck' ? velocity ? 'Wreck in orbit' : 'Wreck' : velocity ? 'Flying Scout' : 'Landed Scout'
  return `${name} ${id.slice(-3).toUpperCase()}`
}

/** The published station, wherever it is seen. */
function stationOf(id: string, positionM: Vec3, velocityMps: Vec3, epochS: number): VisibleObject {
  const { aft, heading } = station.poseAt(epochS)
  return { id, label: 'Station', kind: 'ship', radiusM: station.portM * Math.SQRT2, positionM, velocityMps, station: true, attitude: { ahead: scale(aft, -1), up: heading } }
}
/** The station right behind a Scout that is docked with it. Both are placed by one report, so they fit together. */
function besideStation({ positionM, velocityMps }: OnlineFlight, port: string, epochS: number) {
  return stationOf(STATION_ID, sub(positionM, scale(station.sideOf(station.poseAt(epochS), port), station.portM + SCOUT_PORT_M)), velocityMps, epochS)
}

/** How a flying ship or wreck is turned stays unknown. */
function contactOf(contact: OnlineContact, epochS: number): VisibleObject {
  const { id, as, positionM, velocity } = contact
  if (as === 'station') return stationOf(id, coastedM(contact), velocity ?? [0, 0, 0], epochS)
  return { id, label: contactName(contact), kind: 'ship', radiusM: 8, positionM,
    ...as === 'unknown' || velocity ? { velocityMps: velocity ?? [0, 0, 0] } : standing(positionM), ...as === 'wreck' && { wreck: true } }
}

/** Where a flying ship is by now, when it has only followed gravity since the pulse that found it seconds ago. */
export function coastedM({ positionM, velocity = [0, 0, 0], ageS }: Pick<OnlineContact, 'positionM' | 'velocity' | 'ageS'>): Vec3 {
  const pull = scale(positionM, -muM3PerS2 / length(positionM) ** 3)
  return add(positionM, add(scale(velocity, ageS), scale(pull, velocity.some(Boolean) ? ageS ** 2 / 2 : 0)))
}
/** A ship that can be seen is not shown a second time where the last pulse found it. */
const seenAgainM = 200

/** The planet does not turn, so a place on it keeps its direction. */
const surface = { reference: { bodyId: PLANET_ID, version: 1, digest: onlineCatalog.revision }, spinRad: 0 }

/** A published body at a place, for a body that the scanner found. The published world knows how it looks. */
export function bodyObject(id: string, positionM: Vec3, velocityMps: Vec3): VisibleObject | undefined {
  if (id === publication.planet.id) return { id: PLANET_ID, label: 'Planet', kind: 'planet', radiusM, positionM, velocityMps, ridges, surface }
  if (id === publication.star.id) return { id: STAR_ID, label: 'Star', kind: 'star', radiusM: motion.star_radius_meters, positionM, velocityMps }
  return undefined
}

/** The mark of a place on the globe. */
export function siteMark({ contacts }: VisibleWorld, direction: Vec3) {
  const planet = contacts.find(({ id }) => id === PLANET_ID)
  return planet && selectSite(planet, direction)
}

/** What the cockpit shows: the Scout as Core reports it, with everything that its scanner found. The published motion places
 * the planet, the star and the station as they are at Core's time `epochS`. Ships and wrecks stay where the last pulse found them, unless they are close
 * enough to see. */
export function cockpitWorld(scout: Pick<AboardScout, 'positionM' | 'flight' | 'scanner' | 'beside'>, epochS: number): VisibleWorld {
  const phase = phaseAt(epochS), speed = 2 * Math.PI * orbitM / periodS
  const { bodies = [], contacts = [] } = scout.scanner ?? {}, { beside = [] } = scout
  const docked = beside.find(({ id }) => id === scout.flight?.dockedTo)
  /** Docked ships are joined at their openings, so both bows point away from the other ship. */
  const joined = (ship: VisibleObject, from: Vec3): VisibleObject => ({ ...ship, attitude: { ahead: normal(sub(ship.positionM, from)), up: scout.flight!.heading } })
  const shown = beside.map(other => {
    return other === docked ? joined(shipOf(other, other.id, other.wreck ? 'Docked wreck' : 'Docked Scout'), scout.positionM)
      : shipOf(other, other.id, other.wreck ? 'Wreck beside you' : 'Scout beside you')
  })
  const { flight } = scout, port = flight?.status === 'docked' ? flight.port : undefined
  const hall = port === undefined ? undefined : besideStation(flight!, port, epochS), other = docked ?? hall
  const own = other ? joined(shipOf(scout), other.positionM) : shipOf(scout)
  const farther = contacts.filter(contact => !(hall && contact.as === 'station') && !beside.some(({ positionM }) => length(sub(coastedM(contact), positionM)) < seenAgainM))
  const planet = bodyObject(publication.planet.id, [0, 0, 0], [0, 0, 0])!
  const star = bodyObject(publication.star.id, scale(planetAt(phase), -1), sub(scale(axisX, speed * Math.sin(phase)), scale(axisZ, speed * Math.cos(phase))))!
  return {
    epochS, ship: own,
    contacts: [...bodies.includes(publication.planet.id) ? [planet] : [], ...bodies.includes(publication.star.id) ? [star] : [], ...hall ? [hall] : [], ...shown,
      ...farther.map(contact => contactOf(contact, epochS))],
  }
}

/** The planet's published circular path around its star, from where it is now. */
export function planetPath({ epochS }: VisibleWorld): Trajectory {
  const steps = 1440, start = phaseAt(epochS), now = planetAt(start)
  return { id: PLANET_ID, kind: 'body', positionsM: Array.from({ length: steps + 1 }, (_, step) =>
    sub(planetAt(start + step / steps * 2 * Math.PI), now)) }
}

/** The path that gravity alone gives the Scout: one turn, or until it meets the ground or is far away. */
export function coastingPath({ positionM, velocityMps }: Pick<OnlineFlight, 'positionM' | 'velocityMps'>): Trajectory {
  const turning = cross(positionM, velocityMps), distanceM = length(positionM), path = (positionsM: Vec3[]): Trajectory => ({ id: SHIP_ID, kind: 'ship', positionsM })
  // Straight up or down there is no curve to draw.
  if (length(turning) < 1e-3 * Math.sqrt(muM3PerS2 * distanceM)) return path([])
  const parameterM = dot(turning, turning) / muM3PerS2
  const outward = normal(positionM), along = cross(normal(turning), outward)
  // The equation of a conic, written around the present direction: p / r = 1 + a cos + b sin.
  const a = parameterM / distanceM - 1, b = -dot(velocityMps, outward) * length(turning) / muM3PerS2
  const positions: Vec3[] = [], steps = 360
  for (let step = 0; step <= steps; step++) {
    const angle = step / steps * 2 * Math.PI, share = 1 + a * Math.cos(angle) + b * Math.sin(angle)
    const reachM = parameterM / share
    if (share <= 0 || reachM > radiusM * 50) break
    positions.push(scale(add(scale(outward, Math.cos(angle)), scale(along, Math.sin(angle))), Math.max(reachM, radiusM)))
    if (reachM < radiusM) break
  }
  return path(positions)
}

/** In orbit and in free flight the coasting path is where the Scout goes without more thrust. Other programs do not leave it to coast. */
export const coasts = (flight: OnlineFlight | undefined): flight is OnlineFlight =>
  !!flight && ['orbit', 'drifting', 'orient', 'burn', 'coast', 'velocity', 'capture'].includes(flight.status)

/** Core's time as a moment of the calendar, `inS` seconds from then. */
export const momentAt = (epochS: number, inS = 0) => new Date((motion.reference_unix_seconds + epochS + inS) * 1000).toISOString()
