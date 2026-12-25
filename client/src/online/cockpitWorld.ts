import publication from '../../../core/src/world/publications/starter-zone-s000007-v4.json' with { type: 'json' }
import motion from '../../../core/src/world/publications/starter-zone-s000007-motion-v4.json' with { type: 'json' }
import { add, cross, dot, length, normal, scale, sub, type Vec3 } from '../math.ts'
import type { VisibleObject, VisibleWorld } from '../worldView/model.ts'
import { selectSite, type Trajectory } from '../worldView/navigation.ts'
import { ground, homePlanet, onlineCatalog, type AboardScout, type OnlineFlight } from './world.ts'

export const SHIP_ID = 'scout', PLANET_ID = 'planet', STAR_ID = 'star'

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

function shipOf({ positionM, flight }: Pick<AboardScout, 'positionM' | 'flight'>): VisibleObject {
  const { up, down } = ground.chartAt(positionM)
  const parked = { velocityMps: [0, 0, 0] as Vec3, attitude: { ahead: scale(down, -1), up } }
  const flying = flight && { velocityMps: flight.velocityMps,
    // The roof looks away from the planet. A climbing Scout has raised its bow, so its roof looks where its tail was.
    attitude: { ahead: flight.heading, up: square(normal(positionM), flight.heading) ?? square(down, flight.heading) ?? [1, 0, 0] as Vec3 } }
  return { id: SHIP_ID, label: 'Your Scout', kind: 'ship', radiusM: 8, positionM, ...flying ?? parked }
}

/** The planet does not turn, so a place on it keeps its direction. */
const surface = { reference: { bodyId: PLANET_ID, version: 1, digest: onlineCatalog.revision }, spinRad: 0 }

/** The mark of a place on the globe. */
export const siteMark = ({ contacts }: VisibleWorld, direction: Vec3) => selectSite(contacts.find(({ id }) => id === PLANET_ID)!, direction)

/** What the cockpit shows: the Scout as Core reports it, with the published planet and star. Core reports no other contacts yet. */
export function cockpitWorld(scout: Pick<AboardScout, 'positionM' | 'flight'>, nowMs: number): VisibleWorld {
  const epochS = nowMs / 1000 - motion.reference_unix_seconds, phase = phaseAt(epochS), speed = 2 * Math.PI * orbitM / periodS
  return {
    epochS, ship: shipOf(scout),
    contacts: [
      { id: PLANET_ID, label: 'Planet', kind: 'planet', radiusM, positionM: [0, 0, 0], velocityMps: [0, 0, 0], ridges, surface },
      { id: STAR_ID, label: 'Star', kind: 'star', radiusM: motion.star_radius_meters, positionM: scale(planetAt(phase), -1),
        velocityMps: sub(scale(axisX, speed * Math.sin(phase)), scale(axisZ, speed * Math.cos(phase))) },
    ],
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

/** Only a Scout without thrust follows its coasting path. */
export const coasts = (flight: OnlineFlight | undefined): flight is OnlineFlight => flight?.status === 'orbit' || flight?.status === 'drifting'
