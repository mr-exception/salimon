import { readFileSync } from 'node:fs'
import { atPort, inPlace, meetingStepTicks, portErrors, stepMeeting, type MeetingFlight, type MeetingProgram, type Neighbour } from '../../src/flight/meeting.ts'
import { SCOUT_FLIGHT, type FlightWorld } from '../../src/flight/scout-flight.ts'
import { dockedAt, stationNeighbour } from '../../src/flight/station-port.ts'
import { openStation, type StationPublication } from '../../src/world/station.ts'
import { length, normal, sub, type Vec3 } from '../../src/world/vector.ts'
import { inOrbitFrom } from './meeting.mts'
import { directions, type Terrain } from './sites.mts'

export const stationPublication = JSON.parse(readFileSync(new URL('../../src/world/publications/starter-zone-s000007-station-v1.json', import.meta.url), 'utf8')) as StationPublication

/** The published station, or one that turns at another rate. */
export const stationOf = (world: FlightWorld, radiusM: number, degreesPerS = stationPublication.spin.degreesPerS) =>
  openStation({ ...stationPublication, spin: { ...stationPublication.spin, degreesPerS } }, { radiusM, muM3PerS2: world.muM3PerS2 })
type Station = ReturnType<typeof stationOf>

export interface StationTrip {
  readonly done: boolean
  readonly minutes: number
  readonly energyJ: number
  readonly lowestM: number
  /** The least distance between both centres. */
  readonly closestM: number
  readonly me: MeetingFlight
}

/** Fly one program at a port. `delivered` scales the real thrust, and `fuelS` ends the energy early. */
function flyAt(world: FlightWorld, station: Station, port: string, start: MeetingFlight, program: MeetingProgram,
  until: (me: MeetingFlight, target: Neighbour) => boolean, { delivered = 1, limitS = 6 * 3600, fuelS = Infinity, live = false } = {}): StationTrip {
  const on: FlightWorld = { ...world, kernel: { gravity: world.kernel.gravity, step: (state, seconds, thrust) => world.kernel.step(state, seconds,
    thrust && { ...thrust, powerW: thrust.powerW * delivered, fundedJ: thrust.powerW * delivered * seconds }) } }
  let me: MeetingFlight = { ...start, program }, quanta = 0, ticks = 0, lowestM = Infinity, closestM = Infinity
  const target = () => stationNeighbour(station, port, me.motion.epochS)
  while (me.program && !until(me, target()) && ticks < limitS * 60) {
    const step = live ? 1 : meetingStepTicks(me.program)
    const next = stepMeeting(me, target(), on, step, needed => { quanta += needed; return ticks / 60 < fuelS })
    if (next.kind !== 'flying') break
    me = next.flight
    ticks += step
    lowestM = Math.min(lowestM, length(me.motion.positionM) - me.plan.siteM)
    closestM = Math.min(closestM, length(sub(me.motion.positionM, target().motion.positionM)))
  }
  return { done: until(me, target()), minutes: ticks / 3600, energyJ: quanta / 60, lowestM, closestM, me }
}

/** Meet the station, dock at a port, stay for a while, leave, and wait outside again. */
export function visit(world: FlightWorld, station: Station, port: string, me: MeetingFlight, { delivered = 1, stayS = 0, live = false } = {}) {
  const meeting = flyAt(world, station, port, me, { kind: 'meeting', targetId: station.id, port, stage: 'wait' }, inPlace, { delivered })
  if (!meeting.done) return { meeting }
  const docking = flyAt(world, station, port, meeting.me, { kind: 'docking', targetId: station.id, port, stage: 'around' }, atPort, { delivered, limitS: 1800, live })
  if (!docking.done) return { meeting, docking }
  const errors = portErrors(docking.me, stationNeighbour(station, port, docking.me.motion.epochS))
  const undocking = leave(world, station, port, docking.me, { delivered, stayS, live })
  return { meeting, docking, errors, undocking }
}

/** Let a docked ship go. It keeps the motion of its port. */
export function released(station: Station, port: string, docked: MeetingFlight, epochS: number): MeetingFlight {
  const { program, ...flight } = docked, { heading, aft, spin, positionM, velocityMps } = dockedAt(station, port, epochS)
  return { ...flight, heading, aft, spin, motion: { ...flight.motion, epochS, positionM, velocityMps } }
}
export const leave = (world: FlightWorld, station: Station, port: string, docked: MeetingFlight, { delivered = 1, stayS = 0, fuelS = Infinity, live = false } = {}) =>
  flyAt(world, station, port, released(station, port, docked, docked.motion.epochS + stayS), { kind: 'undocking', targetId: station.id, port }, inPlace,
    { delivered, limitS: 1800, fuelS, live })

/** Takeoffs from the starting site at different times, and from places all over the planet. */
export function visitors(world: FlightWorld, terrain: Terrain) {
  return [
    ...[0, 600, 1800, 4000].map(waitS => ({ name: `starting site, ${waitS} s later`, me: inOrbitFrom(world, terrain, [0, 1, 0], SCOUT_FLIGHT.dryMassKg, waitS) })),
    ...directions(8).map((from: Vec3, index) => ({ name: `place ${index}`, me: inOrbitFrom(world, terrain, normal(from), SCOUT_FLIGHT.dryMassKg * (1 + index / 40), index * 700) })),
  ]
}
