import { add, cross, dot, length, normal, rotateVector, scale, sub, type Vec3 } from '../world/vector.ts'
import type { FlightState, createFlightKernel } from './kernel.ts'

/** Starter Scout values that the owner approved on 2026-12-23. */
export const SCOUT_FLIGHT = {
  dryMassKg: 100_000, aheadW: 20_000_000, reverseW: 10_000_000,
  /** Forecast energy that a program sets aside before it starts, as a multiple. */
  budget: 1.25,
  orbitAltitudeM: 100_000, touchdownMps: 1, maxTouchdownMps: 5,
  /** The hull takes a contact up to this speed unharmed. Above it the ship is destroyed. */
  safeContactMps: 20,
} as const
/** Approved with the values above. */
export const SCOUT_TURN_RAD_PER_S = 5 * Math.PI / 180

// Guidance. The balance study flew these profiles and gains.
const climbM = 3_000, hoverM = 10
/** Clearance of a ship standing on its site, above the contact tolerance of the flight kernel. */
const standM = 0.01
/** The cheapest arc of the balance study that also landed safely with every disturbance. */
export const STARTER_ARC_S = 500
const orbitTolerance = 0.05
const siteToleranceM = 0.5
const forecastStepTicks = 15, coastStepTicks = 60

export interface FlightWorld {
  readonly kernel: Pick<ReturnType<typeof createFlightKernel>, 'gravity' | 'step'>
  readonly frameId: string
  readonly muM3PerS2: number
}

/** A round trip in one plane through the site. All positions are planet-centred. */
export interface FlightPlan {
  readonly up: Vec3
  readonly along: Vec3
  /** Distance of the site from the planet's centre. */
  readonly siteM: number
  readonly arcS: number
}

export type FlightProgram =
  | { readonly kind: 'takeoff'; readonly ticks: number }
  /** Waits for its place in the orbit. */
  | { readonly kind: 'landing' }
  | { readonly kind: 'landing'; readonly ticks: number; readonly errorM: Vec3; readonly errorMps: Vec3 }

/** One ship away from its site. All values survive JSON unchanged. Without a program it only follows gravity. */
export interface ShipFlight {
  readonly motion: FlightState
  readonly heading: Vec3
  readonly plan: FlightPlan
  readonly program?: FlightProgram
  /** Set when a program ended in its verified orbit. */
  readonly orbiting?: true
}

export type FlightStep =
  | { readonly kind: 'flying'; readonly flight: ShipFlight }
  | { readonly kind: 'landed' | 'contact'; readonly flight: ShipFlight; readonly speedMps: number }

/** Pays for thrust in ledger quanta. It grants all of a request or nothing. */
export type FundThrust = (quanta: number) => boolean

const quintic = (u: number) => u ** 3 * (10 - 15 * u + 6 * u * u)
const unit = (value: number) => Math.min(1, Math.max(0, value))
const angleBetween = (a: Vec3, b: Vec3) => Math.atan2(length(cross(a, b)), dot(a, b))

export function planFlight(site: Vec3): FlightPlan {
  const up = normal(site)
  // Any plane through the site works, because the planet does not turn. Keep it well defined everywhere.
  const axis: Vec3 = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]
  return { up, along: normal(sub(axis, scale(up, dot(axis, up)))), siteM: length(site), arcS: STARTER_ARC_S }
}

function guide({ up, along, siteM, arcS }: FlightPlan, { muM3PerS2, kernel }: FlightWorld, epochS: number) {
  const orbitM = siteM + SCOUT_FLIGHT.orbitAltitudeM, rate = Math.sqrt(muM3PerS2 / orbitM ** 3)
  const gravity = length(kernel.gravity(scale(up, siteM), epochS))
  // Vertical legs never need to push the ship down: peak braking or drop stays below 0.7 g.
  const verticalS = Math.sqrt(5.78 * climbM / (0.7 * gravity))
  const polar = (radius: number, angle: number) => add(scale(up, radius * Math.cos(angle)), scale(along, radius * Math.sin(angle)))
  const arcAngle = (t: number) => {
    const u = unit(t / arcS)
    return rate * arcS * (u ** 3 - u ** 4 / 2) + rate * Math.max(0, t - arcS)
  }
  const arc = (t: number) => polar(siteM + climbM + (orbitM - siteM - climbM) * quintic(unit(t / arcS)), arcAngle(t))
  const vertical = (from: number, to: number, t: number) => polar(siteM + from + (to - from) * quintic(unit(t / verticalS)), 0)
  return {
    orbitM, takeoffS: verticalS + arcS, startAngle: -arcAngle(arcS),
    takeoff: (t: number) => t < verticalS ? vertical(standM, climbM, t) : arc(t - verticalS),
    landing: (t: number) => t < arcS ? mirrored(arc(arcS - t)) : t < arcS + verticalS ? vertical(climbM, hoverM, t - arcS)
      : polar(siteM + hoverM - SCOUT_FLIGHT.touchdownMps * (t - arcS - verticalS), 0),
  }
  /** The way down is the way up on the other side of the site. */
  function mirrored(position: Vec3) { return sub(position, scale(along, 2 * dot(position, along))) }
}
type Guide = ReturnType<typeof guide>

function turn(heading: Vec3, goal: Vec3, seconds: number): Vec3 {
  const angle = angleBetween(heading, goal)
  if (angle < 1e-9) return heading
  const axis = cross(heading, goal)
  // Any axis serves a half turn.
  const about = length(axis) > 1e-9 ? axis : cross(heading, Math.abs(heading[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])
  return normal(rotateVector(heading, normal(about), Math.min(angle, SCOUT_TURN_RAD_PER_S * seconds)))
}

/** Height range of the free orbit through this motion, above the site's level. Null when it never returns. */
export function orbitRange({ positionM, velocityMps }: FlightState, { muM3PerS2 }: FlightWorld, { siteM }: FlightPlan) {
  const energy = length(velocityMps) ** 2 / 2 - muM3PerS2 / length(positionM)
  if (energy >= 0) return null
  const momentum = length(cross(positionM, velocityMps)), axis = -muM3PerS2 / (2 * energy)
  const eccentricity = Math.sqrt(Math.max(0, 1 + 2 * energy * momentum ** 2 / muM3PerS2 ** 2))
  return { lowestM: axis * (1 - eccentricity) - siteM, highestM: axis * (1 + eccentricity) - siteM }
}
function inOrbit(motion: FlightState, world: FlightWorld, plan: FlightPlan) {
  const range = orbitRange(motion, world, plan), wanted = SCOUT_FLIGHT.orbitAltitudeM
  return range !== null && range.lowestM > wanted * (1 - orbitTolerance) && range.highestM < wanted * (1 + orbitTolerance)
}

/** Whole ticks until the ship is where its landing starts, or 0 when that is less than one tick away. */
function ticksToLanding({ motion: { positionM, velocityMps }, plan: { up, along } }: ShipFlight, { startAngle }: Guide) {
  const x = dot(positionM, along), y = dot(positionM, up)
  const rate = (y * dot(velocityMps, along) - x * dot(velocityMps, up)) / (x * x + y * y)
  if (!(rate > 0)) return Infinity
  const angle = ((startAngle - Math.atan2(x, y)) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)
  return Math.floor(angle / rate * 60)
}

/** How many ticks, up to a limit, a flight can take as one step because it uses no thrust in them. */
export function ticksWithoutThrust(flight: ShipFlight, world: FlightWorld, most: number): number {
  const { program, plan, motion } = flight
  if (!program || most === 1) return most
  if ('ticks' in program) return 1
  // The last tick before the burn stays single, so that a long step cannot pass its start.
  return Math.max(1, Math.min(most, ticksToLanding(flight, guide(plan, world, motion.epochS)) - 1))
}

const standing = ({ up, siteM }: FlightPlan, { frameId }: FlightWorld, massKg: number, epochS: number): FlightState =>
  ({ frameId, epochS, massKg, positionM: scale(up, siteM + standM), velocityMps: [0, 0, 0] })

/** A ship standing on its site, about to take off. */
export function readyForTakeoff(site: Vec3, world: FlightWorld, massKg: number, epochS: number): ShipFlight {
  const plan = planFlight(site)
  return { plan, heading: plan.up, program: { kind: 'takeoff', ticks: 0 }, motion: standing(plan, world, massKg, epochS) }
}

/** Fly for some 60 Hz ticks as one step. Live flight takes one tick at a time, forecasts take longer steps. */
export function stepFlight(flight: ShipFlight, world: FlightWorld, ticks: number, fund: FundThrust): FlightStep {
  const seconds = ticks / 60
  const { kernel } = world
  let { heading, program } = flight
  const { plan, motion } = flight, { positionM, velocityMps, massKg, epochS } = motion
  const path = program && guide(plan, world, epochS)
  let thrust: { readonly direction: Vec3; readonly watts: number } | undefined
  if (program?.kind === 'landing' && !('ticks' in program)) {
    // Face the braking burn while waiting, and wait one more orbit if there is no time to turn.
    const goal = normal(velocityMps)
    if (ticksToLanding(flight, path!) === 0 && angleBetween(heading, goal) < 0.01) {
      const d = 1 / 8, landing = path!.landing
      program = { kind: 'landing', ticks: 0, errorM: sub(positionM, landing(0)),
        errorMps: sub(velocityMps, scale(sub(landing(d), landing(-d)), 1 / (2 * d))) }
    } else heading = turn(heading, goal, seconds)
  }
  if (program && 'ticks' in program) {
    const at = program.ticks / 60, down = program.kind === 'landing' ? program : undefined
    const target = (t: number) => {
      if (!down) return path!.takeoff(t)
      // The orbit's small errors fade out on the way down.
      const u = unit(t / plan.arcS)
      return add(path!.landing(t), add(scale(down.errorM, 1 - quintic(u)),
        scale(down.errorMps, plan.arcS * u * (1 - u) ** 3 * (1 + 3 * u))))
    }
    const d = 1 / 8, here = target(at), before = target(at - d), after = target(at + d)
    const wanted = sub(add(scale(add(sub(before, scale(here, 2)), after), 1 / d ** 2),
      sub(scale(sub(here, positionM), 0.2), scale(sub(velocityMps, scale(sub(after, before), 1 / (2 * d))), 0.9))),
    kernel.gravity(positionM, epochS))
    // Takeoff pushes Ahead and landing brakes with Reverse. Thrust follows the hull, which turns at a limited rate.
    const mode = down ? -1 : 1
    heading = turn(heading, scale(normal(wanted), mode), seconds)
    const direction = scale(heading, mode)
    const watts = Math.round(Math.min(down ? SCOUT_FLIGHT.reverseW : SCOUT_FLIGHT.aheadW, Math.max(0, dot(wanted, direction)) * massKg))
    if (watts && !fund(watts * ticks)) program = undefined
    else {
      program = { ...program, ticks: program.ticks + ticks }
      if (watts) thrust = { direction, watts }
    }
  }
  const step = kernel.step(motion, seconds, thrust && { direction: thrust.direction, powerW: thrust.watts, fundedJ: thrust.watts * seconds })
  if (step.kind === 'rejected') throw Error('Ship flight left the ordinary flight envelope')
  const { program: _, orbiting, ...rest } = flight
  const next: ShipFlight = { ...rest, heading, motion: step.state, ...(program && { program }), ...(orbiting && !thrust && { orbiting }) }
  if (step.kind === 'contact') {
    const speedMps = length(step.state.velocityMps)
    const safe = length(sub(step.state.positionM, scale(plan.up, plan.siteM))) <= siteToleranceM && speedMps <= SCOUT_FLIGHT.safeContactMps
    if (safe && program?.kind === 'takeoff') {
      // The ground still carries a ship whose thrust has not lifted it yet.
      return { kind: 'flying', flight: { ...next, motion: standing(plan, world, massKg, epochS + seconds) } }
    }
    return { kind: safe ? 'landed' : 'contact', flight: next, speedMps }
  }
  if (program?.kind === 'takeoff' && program.ticks / 60 >= path!.takeoffS) {
    const { program: done, ...coasting } = next
    return { kind: 'flying', flight: inOrbit(step.state, world, plan) ? { ...coasting, orbiting: true } : coasting }
  }
  return { kind: 'flying', flight: next }
}

/** End a program early. Null refuses it where the ship would then fall to its destruction: the running program is
 * already its way to a safe orbit or landing. */
export function cancelFlight({ program, ...free }: ShipFlight, world: FlightWorld): ShipFlight | null {
  if (!program) return null
  if (free.orbiting || inOrbit(free.motion, world, free.plan)) return { ...free, orbiting: true }
  // A fall that the hull survives lasts a few seconds.
  let flight: ShipFlight = free
  for (let left = 30 * 60; left > 0; left -= forecastStepTicks) {
    const next = stepFlight(flight, world, forecastStepTicks, () => false)
    if (next.kind !== 'flying') return next.kind === 'landed' ? free : null
    flight = next.flight
  }
  return null
}

export interface FlightForecast {
  readonly seconds: number
  /** What the program needs, and what it sets aside. */
  readonly thrustQ: number
  readonly reserveQ: number
  readonly touchdownMps?: number
}

/** Fly a program ahead of time by the rules that will execute it. Null refuses a flight that does not end as planned.
 * It works in short parts, so that a live world keeps its pace. */
export async function forecastFlight(start: ShipFlight, world: FlightWorld, pause: () => Promise<unknown>): Promise<FlightForecast | null> {
  let flight = start, thrustQ = 0, ticks = 0
  const fund = (quanta: number) => { thrustQ += quanta; return true }
  const done = (touchdownMps?: number): FlightForecast =>
    ({ seconds: ticks / 60, thrustQ, reserveQ: Math.ceil(thrustQ * SCOUT_FLIGHT.budget), ...(touchdownMps !== undefined && { touchdownMps }) })
  // Two orbits and a landing take less than five hours around any planet these values suit.
  for (let steps = 1; ticks < 5 * 3600 * 60; steps++) {
    const { program } = flight
    if (!program) return flight.orbiting ? done() : null
    let step = forecastStepTicks
    if (!('ticks' in program)) {
      const left = ticksToLanding(flight, guide(flight.plan, world, flight.motion.epochS))
      if (left === Infinity) return null
      step = Math.max(1, Math.min(coastStepTicks, left))
    }
    const next = stepFlight(flight, world, step, fund)
    ticks += step
    if (next.kind === 'landed') return next.speedMps <= SCOUT_FLIGHT.maxTouchdownMps ? done(next.speedMps) : null
    if (next.kind === 'contact') return null
    flight = next.flight
    if (steps % 250 === 0) await pause()
  }
  return null
}
