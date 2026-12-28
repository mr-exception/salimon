import { add, cross, dot, length, normal, rotateVector, scale, sub, type Vec3 } from '../world/vector.ts'
import { angleBetween, inOrbit, orbitPlane, orbitRange, SCOUT_FLIGHT, SCOUT_TURN_RAD_PER_S, type FlightWorld, type FundThrust } from './scout-flight.ts'
import { isRound, SCOUT_MEETING, type MeetingFlight, type Neighbour } from './meeting.ts'
import { spinOn, steer, type Turning } from './spin.ts'

/** Values for #1374 that the owner approved on 2026-12-28. */
export const FREE_FLIGHT = {
  /** The free orbit of a Scout stays between these heights at every moment, so it is safe wherever a program ends. */
  lowestM: 50_000, highestM: 5_000_000,
  /** A wanted velocity counts as reached this close to it, plus what gravity changes in a second. */
  reachedMps: 0.1,
  /** A wanted direction counts as reached this close to it. */
  reachedRad: 0.2 * Math.PI / 180,
  /** No path may come closer to a ship, wreck or station that the scanner shows. */
  clearanceM: 500,
  longestBurnS: 3_600, longestCoastS: 86_400,
  /** Turning and reaching a velocity take far less than this. A program that needs longer cannot get there. */
  longestReachS: 600,
} as const

/** The axes in which a program states a direction or velocity, and what its velocities are relative to.
 * - `planet`: the fixed axes of the planet, at rest with it.
 * - `orbit`: ahead, up and to the side, relative to the round orbit at the present height. Its plane stays the one in which the program started.
 * - `target`: towards another ship or station, up and to the side, relative to that target. */
export type Frame = { readonly kind: 'planet' } | { readonly kind: 'orbit' } | { readonly kind: 'target'; readonly targetId: string }

/** What a program that aims at something remembers: how long it has run, and the plane of the orbit where it started. */
interface Reach { readonly ticks?: number; readonly plane?: Vec3 }

export type FreeProgram = (
  | Reach & { readonly kind: 'orient'; readonly frame: Frame; readonly direction: Vec3 }
  /** Push along the hull until the time is over or the ship reaches the limits. */
  | { readonly kind: 'burn'; readonly mode: 'ahead' | 'reverse'; readonly percent: number; readonly ticksLeft: number }
  | { readonly kind: 'coast'; readonly ticksLeft: number }
  /** Zero is braking in the frame, and matching the velocity of a target. */
  | Reach & { readonly kind: 'velocity'; readonly frame: Frame; readonly velocityMps: Vec3 }
  /** Fly to the round default orbit: half an ellipse from here to its height, and round from there. */
  | { readonly kind: 'capture'; readonly stage: 'transfer' | 'fall' | 'round' }
  /** Why the program pushes no more. It only stops the hull's turn and then ends. */
) & { readonly stopping?: 'done' | 'limits' }

export type FreeEnd = 'done' | 'limits' | 'unfunded' | 'target-lost' | 'not-reached'
export interface FreeFlight extends Omit<MeetingFlight, 'program'> { readonly program?: FreeProgram }
export interface FreeStep {
  readonly kind: 'flying' | 'contact'
  readonly flight: FreeFlight
  /** Why the program ended in this step. */
  readonly ended?: FreeEnd
}

const { sideW } = SCOUT_MEETING
/** The rest of the side thrusters' power is there for pushing. */
const mostTurnW = sideW / 2
/** Main thrust waits until the hull points this close to where it should push. */
const alignedRad = 3 * Math.PI / 180
/** A small rest is closed in this time, so that strong engines do not overshoot. */
const burnS = 0.25
/** The last part of a round orbit is flown like after a lost meeting. */
const nearM = 1_000, climbS = 50, climbMps = 20, trimMps = 2, trimMps2 = 0.1
/** The longest coast and turn, or the longest way back: half a lap at the upper limit and some corrections. */
const longestForecastS = 100_000
/** The most that one step of a forecast may change the velocity. */
const stepMps = 1

export function withinLimits(motion: FreeFlight['motion'], world: FlightWorld, plan: FreeFlight['plan']) {
  const range = orbitRange(motion, world, plan)
  return range !== null && range.lowestM >= FREE_FLIGHT.lowestM && range.highestM <= FREE_FLIGHT.highestM
}

/** The axes of a frame at a ship, and the velocity of something at rest in it. Null without its target. */
export function frameAt(frame: Frame, { motion }: Pick<FreeFlight, 'motion'>, target: Neighbour['motion'] | undefined, world: FlightWorld, plane = orbitPlane(motion)) {
  const { positionM, velocityMps } = motion
  if (frame.kind === 'planet') return { axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as readonly Vec3[], velocityMps: [0, 0, 0] as Vec3 }
  const up = normal(positionM)
  if (frame.kind === 'orbit') {
    const ahead = normal(cross(plane, up))
    return { axes: [ahead, up, cross(ahead, up)], velocityMps: scale(ahead, Math.sqrt(world.muM3PerS2 / length(positionM))) }
  }
  if (!target) return null
  const towards = normal(sub(target.positionM, positionM)), rest = sub(up, scale(towards, dot(up, towards)))
  const above = normal(length(rest) > 1e-6 ? rest : sub(velocityMps, scale(towards, dot(velocityMps, towards))))
  return { axes: [towards, above, cross(towards, above)], velocityMps: target.velocityMps }
}
const inAxes = (axes: readonly Vec3[], [x, y, z]: Vec3) => add(add(scale(axes[0]!, x), scale(axes[1]!, y)), scale(axes[2]!, z))

/** Fly one step of a free program. `target` is what its frame names, at the start of the step. */
export function stepFree(flight: FreeFlight, target: Neighbour['motion'] | undefined, world: FlightWorld, ticks: number, fund: FundThrust): FreeStep {
  const seconds = ticks / 60, { kernel, muM3PerS2: mu } = world, { motion, plan } = flight
  const { positionM, velocityMps, massKg, epochS } = motion
  let { program } = flight, ended: FreeEnd | undefined
  let hull: Turning = { heading: flight.heading, aft: flight.aft, spin: flight.spin ?? [0, 0, 0] }
  let turnW = 0, push: Vec3 | undefined, reached = false

  const turnTo = (heading: Vec3 | undefined) => {
    const goal = heading ?? hull.heading, angle = angleBetween(hull.heading, goal)
    const axis = cross(hull.heading, goal), about = length(axis) > 1e-9 ? normal(axis) : hull.aft
    // The hull may roll as it likes, so its aft side takes the shortest way.
    const aft = angle < 1e-9 ? hull.aft : rotateVector(hull.aft, about, angle)
    const straight = normal(sub(aft, scale(goal, dot(aft, goal))))
    const step = steer(hull, { heading: goal, aft: straight, spin: [0, 0, 0] }, massKg, seconds, mostTurnW)
    hull = step.hull
    turnW = step.watts
  }
  /** Close a small rest with the side thrusters, however the hull points. */
  const trim = (missing: Vec3) => {
    turnTo(undefined)
    push = scale(missing, Math.min(massKg / Math.max(0.5, seconds), (sideW - turnW) / length(missing)))
  }
  /** Turn and push so that this much velocity is gained. `pullMps2` is what gravity adds to it meanwhile. */
  const gain = (missing: Vec3, pullMps2: Vec3) => {
    const spent = (needed: Vec3) => {
      const direction = normal(needed), off = angleBetween(hull.heading, direction)
      const turnS = (angle: number) => angle / SCOUT_TURN_RAD_PER_S * 1.2
      const ahead = { mode: 1, mostW: SCOUT_FLIGHT.aheadW, s: turnS(off) + length(needed) * massKg / SCOUT_FLIGHT.aheadW }
      const reverse = { mode: -1, mostW: SCOUT_FLIGHT.reverseW, s: turnS(Math.PI - off) + length(needed) * massKg / SCOUT_FLIGHT.reverseW }
      return reverse.s < ahead.s ? reverse : ahead
    }
    if (length(missing) < trimMps && length(pullMps2) < trimMps2) return trim(missing)
    // Aim at what is missing when the burn is over.
    let needed = missing, way = spent(needed)
    for (let i = 0; i < 4; i++) { needed = sub(missing, scale(pullMps2, way.s)); way = spent(needed) }
    const heading = scale(normal(needed), way.mode)
    const apart = angleBetween(hull.heading, heading)
    turnTo(heading)
    if (apart < alignedRad) push = scale(hull.heading, way.mode * Math.min(way.mostW, length(needed) * Math.cos(apart) / Math.max(burnS, seconds) * massKg))
  }

  if (program?.stopping) {
    turnTo(undefined)
    reached = true
  } else if (program?.kind === 'orient' || program?.kind === 'velocity') {
    program = { ...program, ticks: (program.ticks ?? 0) + ticks, plane: program.plane ?? orbitPlane(motion) }
    const frame = frameAt(program.frame, flight, target, world, program.plane)
    if (!frame) ended = 'target-lost'
    else if (program.ticks! > FREE_FLIGHT.longestReachS * 60) ended = 'not-reached'
    else if (program.kind === 'orient') {
      const goal = normal(inAxes(frame.axes, program.direction))
      if (angleBetween(hull.heading, goal) < FREE_FLIGHT.reachedRad) reached = true
      else turnTo(goal)
    } else {
      const { velocityMps: relativeMps, plane } = program
      const wanted = ({ axes, velocityMps }: NonNullable<ReturnType<typeof frameAt>>) => add(velocityMps, inAxes(axes, relativeMps))
      const missing = sub(wanted(frame), velocityMps)
      // The wanted velocity changes on the way, too. See what it is after a second.
      const later = frameAt(program.frame, { motion: { ...motion, positionM: add(positionM, velocityMps) } }, target &&
        { positionM: add(target.positionM, target.velocityMps), velocityMps: add(target.velocityMps, kernel.gravity(target.positionM, epochS)) }, world, plane)!
      const pullMps2 = sub(kernel.gravity(positionM, epochS), sub(wanted(later), wanted(frame)))
      if (length(missing) < FREE_FLIGHT.reachedMps + length(pullMps2)) reached = true
      else gain(missing, pullMps2)
    }
  } else if (program?.kind === 'burn') {
    turnTo(undefined)
    const most = program.mode === 'ahead' ? SCOUT_FLIGHT.aheadW : -SCOUT_FLIGHT.reverseW
    push = scale(hull.heading, most * program.percent / 100)
  } else if (program?.kind === 'capture') {
    const r = length(positionM), up = scale(positionM, 1 / r), wantedM = plan.siteM + SCOUT_FLIGHT.orbitAltitudeM
    const ahead = cross(orbitPlane(motion), up), higher = wantedM - r, climbs = dot(velocityMps, up)
    if (program.stage !== 'round' && Math.abs(higher) < nearM) program = { kind: 'capture', stage: 'round' }
    // The other end of the ellipse missed the wanted height, so fly another half.
    else if (program.stage === 'fall' && climbs * higher < 0) program = { kind: 'capture', stage: 'transfer' }
    if (program.stage === 'transfer') {
      const missing = sub(scale(ahead, Math.sqrt(2 * mu * wantedM / (r * (r + wantedM)))), velocityMps)
      if (length(missing) < FREE_FLIGHT.reachedMps) program = { kind: 'capture', stage: 'fall' }
      else gain(missing, scale(up, -mu / r ** 2 + dot(velocityMps, ahead) ** 2 / r))
    }
    if (program.stage === 'fall') {
      // Get ready for the burn at the other end, where the ship moves straight against today's direction.
      turnTo(undefined)
    }
    if (program.stage === 'round') {
      if (isRound(motion, world, plan)) reached = true
      else {
        const climb = Math.max(-climbMps, Math.min(climbMps, higher / climbS))
        const missing = sub(add(scale(ahead, Math.sqrt(mu / r)), scale(up, climb)), velocityMps)
        gain(missing, scale(up, dot(velocityMps, ahead) ** 2 / r - mu / r ** 2))
      }
    }
  }
  if (reached || program?.kind === 'coast') turnTo(undefined)

  let watts = push ? Math.min(Math.round(length(push)), SCOUT_FLIGHT.aheadW) : 0
  /** A ship that a program leaves in the default orbit can land from there, like after a takeoff. */
  const left = (motion: FreeFlight['motion']) => inOrbit(motion, world, plan) && { orbiting: true as const }
  const free = (why?: FreeEnd): FreeStep => {
    // Nothing slows a turn that nobody pays for.
    const { program: _, spin, orbiting, ...rest } = flight
    const turned = spin ? spinOn({ heading: flight.heading, aft: flight.aft, spin }, massKg, seconds) : {}
    const step = kernel.step(motion, seconds)
    if (step.kind === 'rejected') throw Error('Ship flight left the ordinary flight envelope')
    return { kind: step.kind === 'contact' ? 'contact' : 'flying', flight: { ...rest, ...turned, motion: step.state, ...(orbiting ? { orbiting } : why && left(step.state)) }, ...(why && { ended: why }) }
  }
  if (!flight.program || ended) return free(ended)
  let step = kernel.step(motion, seconds, watts ? { direction: push!, powerW: watts, fundedJ: watts * seconds } : undefined)
  if (step.kind === 'rejected') throw Error('Ship flight left the ordinary flight envelope')
  let stopping = reached ? program!.stopping ?? 'done' as const : undefined
  if (watts && !withinLimits(step.state, world, plan)) {
    watts = 0
    stopping = 'limits'
    step = kernel.step(motion, seconds)
    if (step.kind === 'rejected') throw Error('Ship flight left the ordinary flight envelope')
  }
  if ((watts || turnW) && !fund((watts + turnW) * ticks)) return free('unfunded')
  if (!program!.stopping && (program!.kind === 'burn' || program!.kind === 'coast')) {
    const ticksLeft = program!.ticksLeft - ticks
    program = { ...program!, ticksLeft } as FreeProgram
    if (ticksLeft <= 0) stopping ??= 'done'
  }
  const { program: _, spin: _spin, orbiting, ...rest } = flight
  const still = length(hull.spin) < 1e-9, finished = stopping && still
  const next: FreeFlight = { ...rest, heading: hull.heading, aft: hull.aft, ...(!still && { spin: hull.spin }), motion: step.state,
    ...(orbiting && !watts ? { orbiting } : finished && left(step.state)) }
  if (step.kind === 'contact') return { kind: 'contact', flight: next }
  // The hull stops turning before a program ends.
  return finished ? { kind: 'flying', flight: next, ended: stopping! }
    : { kind: 'flying', flight: { ...next, program: stopping ? { ...program!, stopping } : program! } }
}

/** The longest step that keeps a program on its way when nobody watches it live. */
export function freeStepTicks({ program, motion: { massKg } }: FreeFlight, turning = true): number {
  if (!program) return 60
  if (program.stopping) return 1
  if (program.kind === 'coast') return Math.min(60, program.ticksLeft)
  if (program.kind === 'capture' && program.stage === 'fall') return turning ? 15 : 30
  if (program.kind === 'burn') {
    const watts = (program.mode === 'ahead' ? SCOUT_FLIGHT.aheadW : SCOUT_FLIGHT.reverseW) * program.percent / 100
    return Math.max(1, Math.min(15, program.ticksLeft, Math.floor(stepMps * massKg / watts * 60)))
  }
  return 1
}

export type FreeRefusal =
  /** It is on the ground, docked, down, or already follows a program. */
  | 'busy'
  /** Its orbit is not between the heights that free flight allows. */
  | 'outside-limits'
  /** The program would leave those heights, lose its target or not get there in time. */
  | 'unreachable'
  /** The energy or the thrusters do not last for the program and the way back to the default orbit. */
  | 'no-way-back'

export interface FreeForecast {
  readonly seconds: number
  readonly thrustQ: number
  /** What the program sets aside before it starts. */
  readonly reserveQ: number
  /** What must be left besides for the way back to the default orbit. */
  readonly returnQ: number
  /** A burn also ends where the ship would leave the limits. */
  readonly ended: 'done' | 'limits'
  /** The ship when the program ended. */
  readonly flight: FreeFlight
}

/** Fly a program ahead of time on the model of the live flight, and the way back to the default orbit from its end. */
export async function forecastFree(start: FreeFlight, world: FlightWorld, pause: () => Promise<unknown>): Promise<FreeForecast | FreeRefusal> {
  async function through(from: FreeFlight) {
    let flight = from, ticks = 0, thrustQ = 0
    for (let steps = 1; ; steps++) {
      const step = freeStepTicks(flight), next = stepFree(flight, undefined, world, step, quanta => { thrustQ += quanta; return true })
      ticks += step
      flight = next.flight
      if (next.kind === 'contact' || ticks > longestForecastS * 60) return null
      if (next.ended) return { ended: next.ended, flight, ticks, thrustQ }
      if (steps % 250 === 0) await pause()
    }
  }
  const flown = await through(start)
  if (!flown || flown.ended !== 'done' && !(flown.ended === 'limits' && start.program?.kind === 'burn')) return 'unreachable'
  const { flight, ticks, thrustQ, ended } = flown
  const back = isRound(flight.motion, world, flight.plan) ? { ended: 'done', thrustQ: 0 } : await through({ ...flight, program: { kind: 'capture', stage: 'transfer' } })
  if (back?.ended !== 'done') return 'no-way-back'
  const budget = (quanta: number) => Math.ceil(quanta * SCOUT_FLIGHT.budget)
  return { seconds: ticks / 60, thrustQ, reserveQ: budget(thrustQ), returnQ: budget(back.thrustQ), ended: ended as 'done' | 'limits', flight }
}

const finite = (vector: unknown): vector is Vec3 => Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite)
/** Whether a request names a program that a player may start, with values inside the approved bounds. */
export function isFreeProgram(program: FreeProgram): boolean {
  const lasts = (ticks: number, mostS: number) => Number.isSafeInteger(ticks) && ticks > 0 && ticks <= mostS * 60
  switch (program.kind) {
    case 'orient': return ['planet', 'orbit'].includes(program.frame.kind) && finite(program.direction) && Math.abs(length(program.direction) - 1) < 1e-6
    case 'burn': return ['ahead', 'reverse'].includes(program.mode) && Number.isInteger(program.percent) && program.percent >= 1 && program.percent <= 100 && lasts(program.ticksLeft, FREE_FLIGHT.longestBurnS)
    case 'coast': return lasts(program.ticksLeft, FREE_FLIGHT.longestCoastS)
    default: return false
  }
}
