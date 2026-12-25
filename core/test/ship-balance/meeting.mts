import { inPlace, meetingStepTicks, portErrors, portsMeet, stepMeeting, usualAft, type MeetingFlight, type MeetingProgram, type Neighbour } from '../../src/flight/meeting.ts'
import { forecastFlight, readyForLanding, readyForTakeoff, SCOUT_FLIGHT, stepFlight, type FlightWorld, type ShipFlight } from '../../src/flight/scout-flight.ts'
import { length, normal, scale, sub, type Vec3 } from '../../src/world/vector.ts'
import { directions, type Terrain } from './sites.mts'

type Orbiter = ShipFlight & { readonly aft: Vec3 }
const stepTicks = 15

const coast = (flight: ShipFlight, world: FlightWorld, ticks: number) => {
  const step = stepFlight(flight, world, ticks, () => true)
  if (step.kind !== 'flying') throw Error('Orbit ended')
  return step.flight
}

/** Take off from somewhere and fly on in the orbit for a while. */
export function inOrbitFrom(world: FlightWorld, terrain: Terrain, direction: Vec3, massKg: number = SCOUT_FLIGHT.dryMassKg, seconds = 0): Orbiter {
  const up = normal(direction)
  let flight = readyForTakeoff(scale(up, terrain.radiusM + terrain.elevationM(up)), world, massKg, 0)
  while (flight.program) flight = coast(flight, world, stepTicks)
  for (let i = 0; i < seconds; i++) flight = coast(flight, world, 60)
  return { ...flight, aft: usualAft(flight.heading) }
}

export interface Meeting {
  readonly met: boolean
  readonly minutes: number
  readonly energyJ: number
  readonly closestM: number
  readonly lowestM: number
  readonly me: MeetingFlight
  readonly target: Orbiter
}

/** Fly one program beside another ship until `until`. `delivered` scales the real thrust. The target can be lost on the way. */
export function flyBeside(world: FlightWorld, start: MeetingFlight, other: Orbiter, program: MeetingProgram,
  until: (me: MeetingFlight, target: Neighbour) => boolean, { delivered = 1, lostAfterS = Infinity, limitS = 6 * 3600 } = {}): Meeting {
  const kernel: FlightWorld['kernel'] = { gravity: world.kernel.gravity,
    step: (state, seconds, thrust) => world.kernel.step(state, seconds,
      thrust && { ...thrust, powerW: thrust.powerW * delivered, fundedJ: thrust.powerW * delivered * seconds }) }
  const on = { ...world, kernel }
  let me: MeetingFlight = { ...start, program }, target = other, quanta = 0, ticks = 0, closestM = Infinity, lowestM = Infinity
  while (me.program && !until(me, target) && ticks < limitS * 60) {
    const step = meetingStepTicks(me.program)
    const next = stepMeeting(me, ticks / 60 < lostAfterS ? target : undefined, on, step, needed => { quanta += needed; return true })
    if (next.kind !== 'flying') break
    me = next.flight
    target = { ...coast(target, world, step), aft: target.aft }
    ticks += step
    closestM = Math.min(closestM, length(sub(me.motion.positionM, target.motion.positionM)))
    lowestM = Math.min(lowestM, length(me.motion.positionM) - me.plan.siteM)
  }
  return { met: until(me, target), minutes: ticks / 3600, energyJ: quanta / 60, closestM, lowestM, me, target }
}

/** Meet a ship, then dock with it. */
export function meetAndDock(world: FlightWorld, me: Orbiter, target: Orbiter, delivered = 1) {
  // Two takeoffs end at different times, and both ships share one clock.
  const together = { ...me, motion: { ...me.motion, epochS: target.motion.epochS } } as MeetingFlight
  const meeting = flyBeside(world, together, target, { kind: 'meeting', targetId: 'other', stage: 'wait' }, inPlace, { delivered })
  if (!meeting.met) return { meeting }
  const docking = flyBeside(world, meeting.me, meeting.target, { kind: 'docking', targetId: 'other', stage: 'around' }, portsMeet, { delivered, limitS: 1200 })
  return { meeting, docking, errors: portErrors(docking.me, docking.target) }
}

/** Lose the target on the way, come back to a round orbit and land. */
export async function landAfterLoss(world: FlightWorld, terrain: Terrain, me: Orbiter, target: Orbiter, lostAfterS: number) {
  const together = { ...me, motion: { ...me.motion, epochS: target.motion.epochS } } as MeetingFlight
  const back = flyBeside(world, together, target, { kind: 'meeting', targetId: 'other', stage: 'wait' }, () => false, { lostAfterS })
  const { program, aft, ...orbit } = back.me
  return { back, landing: program ? null : await forecastFlight(readyForLanding(orbit, scale([0, 1, 0], terrain.radiusM + terrain.elevationM([0, 1, 0])), world), world, async () => {}) }
}

/** Two takeoffs from one place at different times, and takeoffs from places all over the planet. */
export function orbitPairs(world: FlightWorld, terrain: Terrain) {
  const count = 16, places = directions(count), kg = SCOUT_FLIGHT.dryMassKg
  return [
    ...[30, 120, 300, 600, 1800, 4000].map(waitS => ({ name: `one place, ${waitS} s apart`, me: inOrbitFrom(world, terrain, [0, 1, 0]), target: inOrbitFrom(world, terrain, [0, 1, 0], kg, waitS) })),
    ...places.map((from, index) => ({ name: `places ${index} and ${(index * 5 + 3) % count}`,
      me: inOrbitFrom(world, terrain, from), target: inOrbitFrom(world, terrain, places[(index * 5 + 3) % count]!, kg * 1.1, index * 700) })),
  ]
}
