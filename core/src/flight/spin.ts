import { add, cross, length, normal, rotateVector, scale, sub, type Vec3 } from '../world/vector.ts'
import { attitudeError, localVector, torqueForAngularAcceleration, worldVector, zero, type Body } from '../stabilization/rigid-body.ts'
import { SCOUT_TURN_RAD_PER_S } from './scout-flight.ts'

/** How a Scout turns while its turning counts as motion: near a station that turns, and while it spins freely. */
export const SCOUT_SPIN = {
  /** Its mass counts as spread evenly over this box: across, aft and up. */
  boxM: [8.4, 15, 4],
  /** Lever of the side thrusters that turn it. */
  armM: 5,
} as const

/** Which way a hull is turned. */
export interface Hull {
  readonly heading: Vec3
  readonly aft: Vec3
}
export interface Turning extends Hull {
  readonly spin: Vec3
}

/** Moments about the axes of the hull: across, aft and up. */
export function scoutInertia(massKg: number): Vec3 {
  const [x, y, z] = SCOUT_SPIN.boxM.map(side => side ** 2) as [number, number, number]
  return [massKg / 12 * (y + z), massKg / 12 * (x + z), massKg / 12 * (x + y)]
}

/** A hull as the shared rigid-body rules see it. Their `up` is the aft axis. */
export const bodyOf = ({ heading, aft, spin }: Turning, massKg: number): Body =>
  ({ heading, up: aft, omega: spin, massKg, inertiaKgM2: scoutInertia(massKg), positionM: zero, velocityMps: zero })

const longestStepS = 0.25

/** Turn a hull freely, or under a torque in space. Its angular momentum only changes by that torque. */
export function spinOn(hull: Turning, massKg: number, seconds: number, torqueNm: Vec3 = zero): Turning {
  const inertia = scoutInertia(massKg)
  const momentumOf = ({ heading, aft, spin }: Turning) => {
    const axes = { heading, up: aft }, [x, y, z] = localVector(axes, spin)
    return worldVector(axes, [x * inertia[0], y * inertia[1], z * inertia[2]])
  }
  const spinAt = ({ heading, aft }: Hull, momentum: Vec3) => {
    const axes = { heading, up: aft }, [x, y, z] = localVector(axes, momentum)
    return worldVector(axes, [x / inertia[0], y / inertia[1], z / inertia[2]])
  }
  const turned = ({ heading, aft }: Hull, spin: Vec3, seconds: number): Hull => {
    const next = normal(rotateVector(heading, spin, seconds)), rest = rotateVector(aft, spin, seconds)
    return { heading: next, aft: normal(sub(rest, scale(next, rest[0] * next[0] + rest[1] * next[1] + rest[2] * next[2]))) }
  }
  let now: Hull = hull, momentum = momentumOf(hull)
  for (let left = seconds; left > 1e-9;) {
    const step = Math.min(left, longestStepS), middle = add(momentum, scale(torqueNm, step / 2))
    // The direction halfway keeps the energy of a free tumble, too.
    now = turned(now, spinAt(turned(now, spinAt(now, middle), step / 2), middle), step)
    momentum = add(momentum, scale(torqueNm, step))
    left -= step
  }
  return { ...now, spin: spinAt(now, momentum) }
}

/** Turn a hull with its side thrusters towards a goal that itself turns, and what that takes. */
export function steer(hull: Turning, goal: Turning, massKg: number, seconds: number, mostW: number): { readonly hull: Turning; readonly watts: number } {
  const { armM } = SCOUT_SPIN, body = bodyOf(hull, massKg), most = mostW * armM
  const error = attitudeError(body, { heading: goal.heading, up: goal.aft }), angle = length(error)
  const brakes = most / Math.max(...body.inertiaKgM2) / 2
  const speed = Math.min(SCOUT_TURN_RAD_PER_S, Math.sqrt(2 * brakes * angle), angle / Math.max(1, 2 * seconds))
  const wanted = add(goal.spin, angle > 1e-12 ? scale(error, speed / angle) : zero)
  const asked = torqueForAngularAcceleration(body, scale(sub(wanted, hull.spin), 1 / seconds)), size = length(asked)
  const torqueNm = size > most ? scale(asked, most / size) : asked
  const next = spinOn(hull, massKg, seconds, torqueNm)
  return { hull: next, watts: Math.ceil(length(torqueNm) / armM) }
}

/** The part of a turning frame's own motion that a body in it has to be pushed through. */
export const swing = (spin: Vec3, fromM: Vec3, relativeMps: Vec3): Vec3 =>
  add(cross(spin, cross(spin, fromM)), scale(cross(spin, relativeMps), 2))
