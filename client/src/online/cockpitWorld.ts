import { add, cross, dot, length, normal, scale, sub, type Vec3 } from '../math.ts'
import type { VisibleObject, VisibleWorld } from '../worldView/model.ts'
import { selectSite, type Trajectory } from '../worldView/navigation.ts'
import type { Station } from '../../../core/src/world/station.ts'
import { SCOUT_PORT_M } from '../../../core/src/movement/scout-geometry.ts'
import { referenceUnixS, type Planet, type PublishedWorld } from './worlds.ts'
import type { AboardScout, OnlineContact, OnlineFlight, OnlineScout } from './world.ts'

export const SHIP_ID = 'scout', PLANET_ID = 'planet', STAR_ID = 'star', STATION_ID = 'station'

const phaseAt = ({ orbit: { periodS } }: PublishedWorld, epochS: number) => epochS / periodS * 2 * Math.PI
/** From the star to the planet, in the axes of the ground. */
const planetAt = ({ orbit: { radiusM: orbitM, axes: [axisX, axisZ] } }: PublishedWorld, phase: number) => add(scale(axisX, orbitM * Math.cos(phase)), scale(axisZ, orbitM * Math.sin(phase)))

/** The part of `vector` that is square to `ahead`, or nothing when they point the same way. */
function square(vector: Vec3, ahead: Vec3): Vec3 | undefined {
  const rest = sub(vector, scale(ahead, dot(vector, ahead)))
  return length(rest) > 1e-3 ? normal(rest) : undefined
}

/** A landed Scout stands upright, with its bow along the axes of the ground. */
function standing({ ground }: PublishedWorld, positionM: Vec3) {
  const { up, down } = ground.chartAt(positionM)
  return { velocityMps: [0, 0, 0] as Vec3, attitude: { ahead: scale(down, -1), up } }
}

function shipOf(world: PublishedWorld, { positionM, flight, wreck }: Pick<OnlineScout, 'positionM' | 'flight' | 'wreck'>, id = SHIP_ID, label = 'Your Scout'): VisibleObject {
  const { down } = world.ground.chartAt(positionM)
  const flying = flight && { velocityMps: flight.velocityMps,
    // The roof looks away from the planet. A climbing Scout has raised its bow, so its roof looks where its tail was.
    attitude: { ahead: flight.heading, up: square(normal(positionM), flight.heading) ?? square(down, flight.heading) ?? [1, 0, 0] as Vec3 } }
  return { id, label, kind: 'ship', radiusM: 8, positionM, ...flying ?? standing(world, positionM), ...(wreck && { wreck }) }
}

/** The last digits of its own identity tell a contact from others of its kind. */
export function contactName({ id, as, velocity }: Pick<OnlineContact, 'id' | 'as' | 'velocity'>) {
  if (as === 'station') return 'Station'
  const name = as === 'unknown' ? 'Unknown object' : as === 'wreck' ? velocity ? 'Wreck in orbit' : 'Wreck' : velocity ? 'Flying Scout' : 'Landed Scout'
  return `${name} ${id.slice(-3).toUpperCase()}`
}

/** The published station, wherever it is seen. */
function stationOf(station: Station, id: string, positionM: Vec3, velocityMps: Vec3, epochS: number): VisibleObject {
  const { aft, heading } = station.poseAt(epochS)
  return { id, label: 'Station', kind: 'ship', radiusM: station.portM * Math.SQRT2, positionM, velocityMps, station: true, attitude: { ahead: scale(aft, -1), up: heading } }
}
/** The station right behind a Scout that is docked with it. Both are placed by one report, so they fit together. */
function besideStation(station: Station, { positionM, velocityMps }: OnlineFlight, port: string, epochS: number) {
  return stationOf(station, STATION_ID, sub(positionM, scale(station.sideOf(station.poseAt(epochS), port), station.portM + SCOUT_PORT_M)), velocityMps, epochS)
}

/** How a flying ship or wreck is turned stays unknown. */
function contactOf(world: PublishedWorld, contact: OnlineContact, epochS: number): VisibleObject {
  const { id, as, positionM, velocity } = contact
  if (as === 'station') return stationOf(world.station!, id, coastedM(contact, world.planet), velocity ?? [0, 0, 0], epochS)
  return { id, label: contactName(contact), kind: 'ship', radiusM: 8, positionM,
    ...as === 'unknown' || velocity ? { velocityMps: velocity ?? [0, 0, 0] } : standing(world, positionM), ...as === 'wreck' && { wreck: true } }
}

/** Where a flying ship is by now, when it has only followed gravity since the pulse that found it seconds ago. */
export function coastedM({ positionM, velocity = [0, 0, 0], ageS }: Pick<OnlineContact, 'positionM' | 'velocity' | 'ageS'>, { muM3PerS2 }: Planet): Vec3 {
  const pull = scale(positionM, -muM3PerS2 / length(positionM) ** 3)
  return add(positionM, add(scale(velocity, ageS), scale(pull, velocity.some(Boolean) ? ageS ** 2 / 2 : 0)))
}
/** A ship that can be seen is not shown a second time where the last pulse found it. */
const seenAgainM = 200

/** A published body at a place, for a body that the scanner found. The published world knows how it looks. */
export function bodyObject({ revision, bodyId, starId, planet: { radiusM }, starRadiusM, ridges }: PublishedWorld, id: string, positionM: Vec3, velocityMps: Vec3): VisibleObject | undefined {
  // The planet does not turn, so a place on it keeps its direction.
  const surface = { reference: { bodyId: PLANET_ID, version: 1, digest: revision }, spinRad: 0 }
  if (id === bodyId) return { id: PLANET_ID, label: 'Planet', kind: 'planet', radiusM, positionM, velocityMps, ridges, surface }
  if (id === starId) return { id: STAR_ID, label: 'Star', kind: 'star', radiusM: starRadiusM, positionM, velocityMps }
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
export function cockpitWorld(scout: Pick<AboardScout, 'world' | 'positionM' | 'flight' | 'scanner' | 'beside'>, epochS: number): VisibleWorld {
  const { world } = scout, { radiusM: orbitM, periodS, axes: [axisX, axisZ] } = world.orbit, phase = phaseAt(world, epochS), speed = 2 * Math.PI * orbitM / periodS
  const { bodies = [], contacts = [] } = scout.scanner ?? {}, { beside = [] } = scout
  const docked = beside.find(({ id }) => id === scout.flight?.dockedTo)
  /** Docked ships are joined at their openings, so both bows point away from the other ship. */
  const joined = (ship: VisibleObject, from: Vec3): VisibleObject => ({ ...ship, attitude: { ahead: normal(sub(ship.positionM, from)), up: scout.flight!.heading } })
  const shown = beside.map(other => {
    return other === docked ? joined(shipOf(world, other, other.id, other.wreck ? 'Docked wreck' : 'Docked Scout'), scout.positionM)
      : shipOf(world, other, other.id, other.wreck ? 'Wreck beside you' : 'Scout beside you')
  })
  const { flight } = scout, port = flight?.status === 'docked' ? flight.port : undefined
  const hall = port === undefined ? undefined : besideStation(world.station!, flight!, port, epochS), other = docked ?? hall
  const own = other ? joined(shipOf(world, scout), other.positionM) : shipOf(world, scout)
  const farther = contacts.filter(contact => !(hall && contact.as === 'station') && !beside.some(({ positionM }) => length(sub(coastedM(contact, world.planet), positionM)) < seenAgainM))
  const planet = bodyObject(world, world.bodyId, [0, 0, 0], [0, 0, 0])!
  const star = bodyObject(world, world.starId, scale(planetAt(world, phase), -1), sub(scale(axisX, speed * Math.sin(phase)), scale(axisZ, speed * Math.cos(phase))))!
  return {
    epochS, ship: own,
    contacts: [...bodies.includes(world.bodyId) ? [planet] : [], ...bodies.includes(world.starId) ? [star] : [], ...hall ? [hall] : [], ...shown,
      ...farther.map(contact => contactOf(world, contact, epochS))],
  }
}

/** The planet's published circular path around its star, from where it is now. */
export function planetPath(world: PublishedWorld, { epochS }: VisibleWorld): Trajectory {
  const steps = 1440, start = phaseAt(world, epochS), now = planetAt(world, start)
  return { id: PLANET_ID, kind: 'body', positionsM: Array.from({ length: steps + 1 }, (_, step) =>
    sub(planetAt(world, start + step / steps * 2 * Math.PI), now)) }
}

/** The path that gravity alone gives the Scout: one turn, or until it meets the ground or is far away. */
export function coastingPath({ positionM, velocityMps }: Pick<OnlineFlight, 'positionM' | 'velocityMps'>, { radiusM, muM3PerS2 }: Planet): Trajectory {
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
export const momentAt = (epochS: number, inS = 0) => new Date((referenceUnixS + epochS + inS) * 1000).toISOString()
