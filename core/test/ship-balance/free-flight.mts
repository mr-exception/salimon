import type { MeetingFlight, Neighbour } from '../../src/flight/meeting.ts'
import { orbitPlane, orbitRange, readyForLanding, SCOUT_FLIGHT, stepFlight, forecastFlight, type FlightWorld, type FundThrust } from '../../src/flight/scout-flight.ts'
import { VesperSweepUncertainError } from '../../src/flight/vesper-flight-kernel.ts'
import { cross, length, normal, scale, type Vec3 } from '../../src/world/vector.ts'
import { freeStepTicks, stepFree, withinLimits, type FreeEnd, type FreeFlight, type FreeProgram } from '../../src/flight/free-flight.ts'
import { inOrbitFrom } from './meeting.mts'
import type { Terrain } from './sites.mts'

const orbit = { kind: 'orbit' } as const
export const captureProgram: FreeProgram = { kind: 'capture', stage: 'transfer' }
const seconds = (value: number) => Math.round(value * 60)

/** Programs one after the other, each from the default orbit. */
export const plans: readonly { readonly name: string; readonly programs: readonly FreeProgram[] }[] = [
  { name: 'Climb: face ahead, 10 % for 10 s', programs: [{ kind: 'orient', frame: orbit, direction: [1, 0, 0] }, { kind: 'burn', mode: 'ahead', percent: 10, ticksLeft: seconds(10) }] },
  { name: 'Sink: face ahead, Reverse 1 % for 50 s', programs: [{ kind: 'orient', frame: orbit, direction: [1, 0, 0] }, { kind: 'burn', mode: 'reverse', percent: 1, ticksLeft: seconds(50) }] },
  { name: 'Full thrust until the limit', programs: [{ kind: 'orient', frame: orbit, direction: [1, 0, 0] }, { kind: 'burn', mode: 'ahead', percent: 100, ticksLeft: seconds(3600) }] },
  { name: 'Full thrust down until the limit', programs: [{ kind: 'orient', frame: orbit, direction: [0, -1, 0] }, { kind: 'burn', mode: 'ahead', percent: 100, ticksLeft: seconds(3600) }] },
  { name: '300 m/s faster than the round orbit', programs: [{ kind: 'velocity', frame: orbit, velocityMps: [300, 0, 0] }] },
  { name: '1 km/s to the side', programs: [{ kind: 'velocity', frame: orbit, velocityMps: [0, 0, 1000] }] },
  { name: 'Climb, coast an hour, brake to a round orbit', programs: [{ kind: 'velocity', frame: orbit, velocityMps: [300, 50, 0] }, { kind: 'coast', ticksLeft: seconds(3600) }, { kind: 'velocity', frame: orbit, velocityMps: [0, 0, 0] }] },
  { name: 'Stop above the planet', programs: [{ kind: 'velocity', frame: { kind: 'planet' }, velocityMps: [0, 0, 0] }] },
  { name: 'Match a ship 9 km ahead in another plane', programs: [{ kind: 'velocity', frame: { kind: 'target', targetId: 'other' }, velocityMps: [0, 0, 0] }] },
  { name: 'Face that ship', programs: [{ kind: 'orient', frame: { kind: 'target', targetId: 'other' }, direction: [1, 0, 0] }] },
]

export interface Leg {
  readonly ended?: FreeEnd | 'contact'
  readonly flight: FreeFlight
  readonly seconds: number
  readonly energyJ: number
  /** Whether the free orbit stayed inside the limits after every step. */
  readonly safe: boolean
  readonly turnRadS: number
}
export interface Conditions {
  /** Real thrust for each part that the program asked and paid for. */
  readonly delivered?: number
  /** Energy after which nothing is left. */
  readonly budgetJ?: number
  /** Always fly single ticks, like the live world. */
  readonly live?: boolean
  readonly watch?: (flight: FreeFlight) => void
}

/** Fly one program to its end. */
export function flyFree(world: FlightWorld, start: FreeFlight, program: FreeProgram, other?: Neighbour['motion'], { delivered = 1, budgetJ = Infinity, live = false, watch }: Conditions = {}): Leg {
  const on: FlightWorld = { ...world, kernel: { gravity: world.kernel.gravity,
    step: (state, seconds, thrust) => world.kernel.step(state, seconds, thrust && { ...thrust, powerW: thrust.powerW * delivered, fundedJ: thrust.powerW * delivered * seconds }) } }
  let flight: FreeFlight = { ...start, program }, target = other, quanta = 0, ticks = 0, safe = true, turnRadS = 0
  const fund: FundThrust = needed => quanta + needed <= budgetJ * 60 && ((quanta += needed), true)
  for (;;) {
    const step = live ? 1 : freeStepTicks(flight), next = stepFree(flight, target, on, step, fund)
    ticks += step
    flight = next.flight
    safe &&= withinLimits(flight.motion, world, flight.plan)
    turnRadS = Math.max(turnRadS, length(flight.spin ?? [0, 0, 0]))
    watch?.(flight)
    if (target) {
      const moved = world.kernel.step({ ...flight.motion, ...target, epochS: start.motion.epochS + (ticks - step) / 60 }, step / 60)
      if (moved.kind === 'advanced') target = moved.state
    }
    if (next.kind === 'contact' || !flight.program) return { ended: next.kind === 'contact' ? 'contact' : next.ended, flight, seconds: ticks / 60, energyJ: quanta / 60, safe, turnRadS }
  }
}

/** How far ahead the other ship is, about 9 km. */
const nearRad = 0.003

/** A Scout in the default orbit, and another one ahead of it whose orbit is tilted by about 1°. */
export const scoutInOrbit = (world: FlightWorld, terrain: Terrain, massKg: number = SCOUT_FLIGHT.dryMassKg): FreeFlight => {
  const { program, ...flight } = inOrbitFrom(world, terrain, [0, 1, 0], massKg) as MeetingFlight
  return flight
}
export function otherShip({ motion }: FreeFlight, { muM3PerS2 }: FlightWorld): Neighbour['motion'] {
  const r = length(motion.positionM), up = normal(motion.positionM), side = orbitPlane(motion), ahead = cross(side, up)
  const at = (angle: number): Vec3 => normal([0, 1, 2].map(i => up[i]! * Math.cos(angle) + ahead[i]! * Math.sin(angle)) as unknown as Vec3)
  const positionM = scale(at(nearRad), r), along = at(nearRad + Math.PI / 2)
  const tilted = normal([0, 1, 2].map(i => along[i]! * Math.cos(0.02) + side[i]! * Math.sin(0.02)) as unknown as Vec3)
  return { positionM, velocityMps: scale(tilted, Math.sqrt(muM3PerS2 / r)) }
}

/** Fly a plan, return to the default orbit and ask the live landing program whether it lands from there. */
export async function outing(world: FlightWorld, start: FreeFlight, programs: readonly FreeProgram[], conditions: Conditions = {}) {
  const other = otherShip(start, world), legs: Leg[] = []
  let flight = start
  for (const program of programs) {
    const leg = flyFree(world, flight, program, other, conditions)
    legs.push(leg)
    flight = leg.flight
    if (leg.ended !== 'done') break
  }
  const range = orbitRange(flight.motion, world, flight.plan)
  const back = flyFree(world, flight, captureProgram, undefined, conditions)
  const { aft, spin, program, ...orbiter } = back.flight
  const landing = back.ended === 'done' ? await forecastFlight(readyForLanding(orbiter, scale(flight.plan.up, flight.plan.siteM), world), world, async () => {}) : null
  return { legs, range, back, landing }
}

/** Coast for some days and tell between which heights the free orbit stayed. */
export function drift(world: FlightWorld, radiusM: number, highestM: number, tiltRad: number, days: number, lowestM: number) {
  const nearM = radiusM + lowestM, farM = radiusM + highestM
  let flight = { plan: { up: [1, 0, 0], along: [0, 1, 0], siteM: radiusM, arcS: 0 }, heading: [1, 0, 0],
    motion: { frameId: world.frameId, epochS: 3e7, massKg: SCOUT_FLIGHT.dryMassKg, positionM: [0, Math.cos(tiltRad) * nearM, Math.sin(tiltRad) * nearM],
      velocityMps: [Math.sqrt(2 * world.muM3PerS2 * farM / (nearM * (nearM + farM))), 0, 0] } } as Parameters<typeof stepFlight>[0]
  let lowest = Infinity, highest = 0
  for (let second = 0; second < days * 86_400; second++) {
    let next: ReturnType<typeof stepFlight>
    try { next = stepFlight(flight, world, 60, () => false) } catch (error) {
      // The terrain sweep gives up only on a grazing pass within its error bound of the ground.
      if (!(error instanceof VesperSweepUncertainError)) throw error
      return null
    }
    if (next.kind !== 'flying') return null
    flight = next.flight
    if (second % 600 === 0) {
      const range = orbitRange(flight.motion, world, flight.plan)!
      lowest = Math.min(lowest, range.lowestM)
      highest = Math.max(highest, range.highestM)
    }
  }
  return { lowestM: lowest, highestM: highest, lapS: 2 * Math.PI * Math.sqrt(((nearM + farM) / 2) ** 3 / world.muM3PerS2) }
}
