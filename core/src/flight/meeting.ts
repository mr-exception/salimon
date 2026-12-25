import { add, cross, dot, length, normal, rotateVector, scale, sub, type Vec3 } from '../world/vector.ts'
import { SCOUT_PORT_M } from '../movement/scout-geometry.ts'
import type { FlightState } from './kernel.ts'
import { angleBetween, inOrbit, orbitPlane, orbitRange, SCOUT_FLIGHT, SCOUT_TURN_RAD_PER_S, stepFlight, turn,
  type FlightForecast, type FlightWorld, type FundThrust, type ShipFlight } from './scout-flight.ts'

/** Approved values for meeting and docking, from #1282. */
export const SCOUT_MEETING = {
  /** Small thrusters that push the ship in any direction without turning it. */
  sideW: 20_000,
  /** Where a ship waits beside another one, from centre to centre. */
  holdM: 50,
  /** The docking port is the aft opening. This is its distance from the ship's centre. */
  portM: SCOUT_PORT_M,
  /** Speed of the last metres to the port. */
  dockingMps: 0.3,
  contact: { separationM: 0.3, relativeSpeedMps: 0.5, relativeRotationRadS: 0.01, axisErrorRad: 3 * Math.PI / 180, rollErrorRad: 3 * Math.PI / 180 },
  /** Speed on the way around the planet, relative to the target. */
  chaseMps: 2_000,
} as const

/** An orbit this close to the wanted height all around is as good as the one after a takeoff. */
const roundM = 1_000
/** Speed and pace at which a round orbit moves to the wanted height. */
const climbMps = 100, climbS = 50

const { sideW, holdM, chaseMps, portM, dockingMps, contact } = SCOUT_MEETING
/** Main thrust hands over to the small thrusters inside this range and speed. */
const nearM = 300, nearMps = 5
/** Main thrust aims to stop this far away. */
const stopM = 200
/** The way to a place beside the target keeps this distance from its centre. */
const clearM = 35
/** The closing speed always allows this braking, far below what the main thrust can give. */
const brakeMps2 = 5
/** From here the ship goes straight in to the port. */
const lineupM = 20
/** What a day in the waiting place takes at most. The simulation used 1 W on average. */
const waitingQ = 10 * 86_400 * 60
/** Two orbits come together well within this time. */
const longestS = 6 * 3600

export interface Neighbour {
  readonly motion: Pick<FlightState, 'positionM' | 'velocityMps'>
  readonly heading: Vec3
  readonly aft: Vec3
}

export type MeetingProgram =
  /** Waits for the place where both orbits cross, and flies along the target's orbit from there. */
  | { readonly kind: 'meeting'; readonly targetId: string; readonly stage: 'wait' | 'chase' | 'hold' }
  | { readonly kind: 'docking'; readonly targetId: string; readonly stage: 'around' | 'in' }
  /** Backs straight away from the other port, and goes on to the waiting place. */
  | { readonly kind: 'undocking'; readonly targetId: string }
  /** Goes back to a round orbit after its target was lost. */
  | { readonly kind: 'settling' }

export interface MeetingFlight extends Omit<ShipFlight, 'program'> {
  readonly aft: Vec3
  readonly program?: MeetingProgram
}
export interface MeetingStep {
  readonly kind: 'flying' | 'contact'
  readonly flight: MeetingFlight
}

/** Aft direction of a ship that nobody has turned about its Ahead axis yet. */
export const usualAft = (heading: Vec3): Vec3 =>
  normal(cross(heading, cross(Math.abs(heading[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], heading)))

/** The way from here to a place in the target's orbit, along the orbit, and the target's velocity as it would be here. */
function along({ positionM }: FlightState, target: Neighbour['motion'], goal: Vec3) {
  const plane = orbitPlane(target as FlightState), aside = dot(positionM, plane)
  const up = normal(sub(positionM, scale(plane, aside))), ahead = cross(plane, up), other = normal(goal)
  const angle = Math.atan2(dot(cross(up, other), plane), dot(up, other)), r = length(goal)
  return { way: add(add(scale(ahead, angle * r), scale(up, r - dot(positionM, up))), scale(plane, -aside)),
    velocityMps: rotateVector(target.velocityMps, plane, -Math.atan2(dot(cross(up, normal(target.positionM)), plane), dot(up, normal(target.positionM)))) }
}

/** Seconds until the ship passes the plane of the target's orbit. Zero when both share it. */
function toPlane({ positionM, velocityMps }: FlightState, target: Neighbour['motion']) {
  const plane = orbitPlane({ positionM, velocityMps } as FlightState), wanted = orbitPlane(target as FlightState)
  if (length(cross(plane, wanted)) < 1e-4) return 0
  const node = normal(cross(plane, wanted)), at = normal(positionM)
  const left = Math.atan2(dot(cross(at, node), plane), dot(at, node))
  return (left % Math.PI + Math.PI) % Math.PI / (length(velocityMps) / length(positionM))
}

const limited = (value: Vec3, most: number) => length(value) > most ? scale(value, most / length(value)) : value

/** Turn the hull to a wanted Ahead and aft direction at the approved rate. */
function attitude(heading: Vec3, aft: Vec3, goal: Vec3, goalAft: Vec3 | undefined, seconds: number) {
  const next = turn(heading, goal, seconds), axis = cross(heading, next)
  let turned = length(axis) > 1e-12 ? rotateVector(aft, normal(axis), angleBetween(heading, next)) : aft
  turned = normal(sub(turned, scale(next, dot(turned, next))))
  if (!goalAft || angleBetween(next, goal) > 1e-6) return { heading: next, aft: turned }
  const roll = Math.atan2(dot(next, cross(turned, goalAft)), dot(turned, goalAft))
  const most = SCOUT_TURN_RAD_PER_S * seconds
  return { heading: next, aft: normal(rotateVector(turned, next, Math.max(-most, Math.min(most, roll)))) }
}

/** What the port of a ship and the port beside it still lack to latch. */
export function portErrors(flight: Pick<MeetingFlight, 'motion' | 'aft' | 'heading'>, target: Neighbour) {
  const port = (body: Neighbour) => add(body.motion.positionM, scale(body.aft, portM))
  return { separationM: length(sub(port(flight), port(target))),
    relativeSpeedMps: length(sub(flight.motion.velocityMps, target.motion.velocityMps)),
    axisErrorRad: angleBetween(flight.aft, scale(target.aft, -1)), rollErrorRad: angleBetween(flight.heading, target.heading) }
}
export function portsMeet(flight: Pick<MeetingFlight, 'motion' | 'aft' | 'heading'>, target: Neighbour) {
  const errors = portErrors(flight, target)
  return (Object.keys(errors) as (keyof typeof errors)[]).every(key => errors[key] <= contact[key])
}

/** The common centre of mass of two ships and its motion. */
export function centreOf({ motion: a }: Pick<ShipFlight, 'motion'>, { motion: b }: Pick<ShipFlight, 'motion'>): FlightState {
  const massKg = a.massKg + b.massKg
  const mean = (one: Vec3, two: Vec3) => scale(add(scale(one, a.massKg), scale(two, b.massKg)), 1 / massKg)
  return { ...a, massKg, positionM: mean(a.positionM, b.positionM), velocityMps: mean(a.velocityMps, b.velocityMps) }
}
/** Two ships joined at their ports around a common centre of mass. The first one keeps the way it is turned. */
export function join<A extends MeetingFlight, B extends MeetingFlight>(one: A, two: B, centre = centreOf(one, two)): readonly [A, B] {
  const placed = ({ motion: { massKg } }: MeetingFlight, alongM: number) =>
    ({ ...centre, massKg, positionM: add(centre.positionM, scale(one.aft, alongM)) })
  const apartM = 2 * portM / centre.massKg
  return [{ ...one, motion: placed(one, -apartM * two.motion.massKg) },
    { ...two, heading: one.heading, aft: scale(one.aft, -1), motion: placed(two, apartM * one.motion.massKg) }]
}

/** Whether a ship circles the planet where a takeoff would have left it. A landing starts from there. */
export function isRound(motion: FlightState, world: FlightWorld, plan: ShipFlight['plan']) {
  const range = orbitRange(motion, world, plan), wanted = SCOUT_FLIGHT.orbitAltitudeM
  return range !== null && range.lowestM > wanted - roundM && range.highestM < wanted + roundM
}

/** Fly one step beside or towards another ship. Without a target the program ends in a round orbit. */
export function stepMeeting(flight: MeetingFlight, target: Neighbour | undefined, world: FlightWorld, ticks: number, fund: FundThrust): MeetingStep {
  const seconds = ticks / 60, { kernel, muM3PerS2: mu } = world, { motion, plan } = flight
  const { positionM, velocityMps, massKg, epochS } = motion
  let { heading, aft, program } = flight
  let push: Vec3 | undefined
  let done = false
  if (program && program.kind !== 'settling' && !target) program = { kind: 'settling' }

  /** Main thrust along the hull that closes a velocity difference. */
  const burn = (missing: Vec3, withinS: number) => {
    ({ heading, aft } = attitude(heading, aft, normal(missing), undefined, seconds))
    const along = Math.max(0, dot(heading, normal(missing)))
    if (along > 0.9) push = scale(heading, Math.min(SCOUT_FLIGHT.aheadW, length(missing) / Math.max(withinS, seconds) * massKg) * along)
  }

  if (program?.kind === 'settling') {
    const higher = SCOUT_FLIGHT.orbitAltitudeM + plan.siteM - length(positionM), falls = dot(positionM, velocityMps) < 0
    const round = sub(scale(normal(cross(orbitPlane(motion), positionM)), Math.sqrt(mu / length(positionM))), velocityMps)
    if (isRound(motion, world, plan)) done = true
    // The way back in from a wider orbit passes this height once a lap.
    else if (Math.abs(higher) < 4_000 || falls && higher > 0) {
      const climb = Math.max(-climbMps, Math.min(climbMps, higher / climbS))
      const missing = add(round, scale(normal(positionM), climb))
      if (length(missing) > nearMps) burn(missing, 0.5)
      else push = limited(scale(missing, massKg / 2), sideW)
    }
    else heading = turn(heading, normal(scale(velocityMps, -1)), seconds)
  }

  if (program?.kind === 'meeting' && target) {
    const goal = add(target.motion.positionM, scale(normal(target.motion.velocityMps), -holdM))
    const off = sub(goal, positionM), drift = sub(target.motion.velocityMps, velocityMps)
    const orbit = along(motion, target.motion, goal), rest = sub(orbit.velocityMps, velocityMps)
    if (program.stage === 'wait') {
      const left = toPlane(motion, target.motion), halfS = length(rest) * massKg / SCOUT_FLIGHT.aheadW / 2
      const halfLapS = Math.PI * length(positionM) / length(velocityMps)
      // Turn the hull on the way, and burn evenly around the crossing.
      if (left > halfS && left < halfLapS - halfS) ({ heading, aft } = attitude(heading, aft, normal(rest), undefined, seconds))
      else program = { ...program, stage: 'chase' }
    }
    if (program.stage === 'chase') {
      if (length(off) < nearM && length(drift) < nearMps) program = { ...program, stage: 'hold' }
      else {
        const { way } = orbit, speed = Math.min(chaseMps, 2 + 0.8 * Math.sqrt(2 * brakeMps2 * Math.max(0, length(way) - stopM)))
        // A ship that is faster or slower than the orbit has to be held on its round way.
        const up = normal(positionM), climb = dot(velocityMps, up), turning = -(length(velocityMps) ** 2 - climb ** 2) / length(positionM)
        const held = sub(scale(up, turning), kernel.gravity(positionM, epochS))
        burn(add(add(rest, scale(normal(way), speed)), held), 1)
      }
    }
    if (program.stage === 'hold') push = beside(detour(off), drift)
  }

  if (program?.kind === 'undocking' && target) {
    const { motion: other, aft: out } = target, outM = 2 * portM + lineupM
    if (length(sub(positionM, other.positionM)) > outM) program = { kind: 'meeting', targetId: program.targetId, stage: 'hold' }
    else push = beside(sub(add(other.positionM, scale(out, outM + 2)), positionM), sub(other.velocityMps, velocityMps))
  }

  if (program?.kind === 'docking' && target) {
    const { motion: other } = target, drift = sub(other.velocityMps, velocityMps)
    const from = sub(positionM, other.positionM), away = normal(from), aside = angleBetween(away, target.aft)
    ;({ heading, aft } = attitude(heading, aft, target.heading, scale(target.aft, -1), seconds))
    const { axisErrorRad, rollErrorRad } = portErrors({ motion, aft, heading }, target)
    const straight = Math.max(axisErrorRad, rollErrorRad) < 0.005
    if (program.stage === 'around') {
      // Circle the target at a safe distance, then stop in front of its port.
      const next = aside < 1e-3 ? target.aft : rotateVector(away, normal(length(cross(away, target.aft)) > 1e-6 ? cross(away, target.aft) : target.heading), Math.min(aside, 0.3))
      const off = sub(add(other.positionM, scale(next, aside > 0.05 ? holdM : 2 * portM + lineupM)), positionM)
      push = beside(off, drift)
      if (aside < 0.05 && length(off) < 0.1 && length(drift) < 0.02 && straight) program = { ...program, stage: 'in' }
    } else {
      const line = scale(target.aft, dot(from, target.aft)), sideways = sub(line, from)
      const speed = scale(target.aft, -dockingMps)
      push = scale(add(add(drift, speed), scale(sideways, 0.2)), massKg / 2)
    }
  }

  /** The way to a place beside the target, or to the next place on the way around it. */
  function detour(off: Vec3): Vec3 {
    const centre = target!.motion.positionM, from = sub(positionM, centre), goal = add(from, off)
    const share = Math.min(1, Math.max(0, -dot(from, off) / dot(off, off)))
    if (!(length(add(from, scale(off, share))) < clearM) || share === 0 || share === 1) return off
    const axis = cross(from, goal), about = length(axis) > 1e-6 ? normal(axis) : normal(cross(from, heading))
    return sub(scale(rotateVector(normal(from), about, 0.5), Math.max(holdM, length(from) * 0.8)), from)
  }

  /** Small thrusters bring the ship to a place beside the target and stop it there. */
  function beside(off: Vec3, drift: Vec3): Vec3 {
    const most = sideW / massKg, wanted = scale(normal(off), Math.min(3, 0.1 * length(off), Math.sqrt(most * length(off))))
    // Gravity differs a little between the two places.
    const tide = sub(kernel.gravity(target!.motion.positionM, epochS), kernel.gravity(positionM, epochS))
    return scale(add(scale(add(drift, length(off) > 1e-9 ? wanted : [0, 0, 0]), 1 / 2), tide), massKg)
  }
  if (push && (program?.kind === 'docking' || program?.kind === 'undocking' || program?.kind === 'meeting' && program.stage === 'hold')) push = limited(push, sideW)

  let watts = push ? Math.round(length(push)) : 0
  if (watts && !fund(watts * ticks)) { watts = 0; program = undefined }
  const step = kernel.step(motion, seconds, watts ? { direction: normal(push!), powerW: watts, fundedJ: watts * seconds } : undefined)
  if (step.kind === 'rejected') throw Error('Ship flight left the ordinary flight envelope')
  const { program: _, orbiting: __, ...others } = flight
  const next = { ...others, heading, aft, motion: step.state }
  if (step.kind === 'contact') return { kind: 'contact', flight: next }
  return { kind: 'flying', flight: { ...next, ...(program && !done && { program }), ...(inOrbit(step.state, world, plan) && { orbiting: true as const }) } }
}

/** Whether a ship rests in its place beside the target. */
export const inPlace = ({ program, motion }: MeetingFlight, { motion: other }: Pick<Neighbour, 'motion'>) => program?.kind === 'meeting' && program.stage === 'hold' &&
  Math.abs(length(sub(motion.positionM, other.positionM)) - holdM) < 0.5 && length(sub(motion.velocityMps, other.velocityMps)) < 0.1

/** Whether a ship has reached the port that its program docks with. */
export const atPort = (flight: MeetingFlight, target: Neighbour) => flight.program?.kind === 'docking' && flight.program.stage === 'in' && portsMeet(flight, target)

/** Fly a program beside another ship ahead of time, like `forecastFlight`. The target only coasts. */
export async function forecastMeeting(start: MeetingFlight, { aft, ...other }: ShipFlight & Pick<Neighbour, 'aft'>, world: FlightWorld, pause: () => Promise<unknown>): Promise<FlightForecast | null> {
  let flight = start, target: ShipFlight = other, thrustQ = 0, ticks = 0
  for (let steps = 1; ticks < longestS * 60; steps++) {
    if (inPlace(flight, target) || atPort(flight, { ...target, aft })) return { seconds: ticks / 60, thrustQ, reserveQ: Math.ceil(thrustQ * SCOUT_FLIGHT.budget) + waitingQ }
    const step = meetingStepTicks(flight.program!)
    const next = stepMeeting(flight, { ...target, aft }, world, step, quanta => { thrustQ += quanta; return true })
    const coasted = stepFlight(target, world, step, () => false)
    if (next.kind !== 'flying' || !next.flight.program || coasted.kind !== 'flying') return null
    flight = next.flight
    target = coasted.flight
    ticks += step
    if (steps % 250 === 0) await pause()
  }
  return null
}

/** The longest step that keeps a program on its way when nobody watches it live. */
export const meetingStepTicks = (program: MeetingProgram) =>
  program.kind === 'settling' || program.kind === 'meeting' && program.stage !== 'chase' ? 60 : 15
