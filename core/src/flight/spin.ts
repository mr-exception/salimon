import { add, cross, length, scale, sub, type Vec3 } from '../world/vector.ts'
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

/** Turn a hull freely, or under a torque in space. Its angular momentum only changes by that torque.
 * After days without Core this takes millions of steps before anybody can play, so it works on plain numbers. */
export function spinOn(hull: Turning, massKg: number, seconds: number, torqueNm: Vec3 = zero): Turning {
  const [acrossKgM2, aftKgM2, upKgM2] = scoutInertia(massKg)
  const [torqueX, torqueY, torqueZ] = torqueNm
  const axes = { heading: hull.heading, up: hull.aft }, [across, aft, up] = localVector(axes, hull.spin)
  let [momentumX, momentumY, momentumZ] = worldVector(axes, [across * acrossKgM2, aft * aftKgM2, up * upKgM2])
  let [headingX, headingY, headingZ] = hull.heading, [aftX, aftY, aftZ] = hull.aft
  for (let left = seconds; left > 1e-9;) {
    const step = Math.min(left, longestStepS)
    const middleX = momentumX + torqueX * (step / 2), middleY = momentumY + torqueY * (step / 2), middleZ = momentumZ + torqueZ * (step / 2)
    // The direction halfway keeps the energy of a free tumble, too.
    let hx = headingX, hy = headingY, hz = headingZ, ax = aftX, ay = aftY, az = aftZ
    for (const turnS of [step / 2, step]) {
      // How fast the hull spins when it points this way.
      const cx = ay * hz - az * hy, cy = az * hx - ax * hz, cz = ax * hy - ay * hx
      const aboutAcross = (cx * middleX + cy * middleY + cz * middleZ) / acrossKgM2
      const aboutAft = (ax * middleX + ay * middleY + az * middleZ) / aftKgM2
      const aboutUp = (hx * middleX + hy * middleY + hz * middleZ) / upKgM2
      const spinX = cx * aboutAcross + ax * aboutAft + hx * aboutUp
      const spinY = cy * aboutAcross + ay * aboutAft + hy * aboutUp
      const spinZ = cz * aboutAcross + az * aboutAft + hz * aboutUp
      // Turn both axes from where the step began.
      hx = headingX; hy = headingY; hz = headingZ; ax = aftX; ay = aftY; az = aftZ
      const speed = Math.hypot(spinX, spinY, spinZ)
      if (speed > 0) {
        const x = spinX * (1 / speed), y = spinY * (1 / speed), z = spinZ * (1 / speed)
        const cos = Math.cos(speed * turnS), sin = Math.sin(speed * turnS)
        const headingAlong = (x * headingX + y * headingY + z * headingZ) * (1 - cos)
        const aftAlong = (x * aftX + y * aftY + z * aftZ) * (1 - cos)
        hx = headingX * cos + (y * headingZ - z * headingY) * sin + x * headingAlong
        hy = headingY * cos + (z * headingX - x * headingZ) * sin + y * headingAlong
        hz = headingZ * cos + (x * headingY - y * headingX) * sin + z * headingAlong
        ax = aftX * cos + (y * aftZ - z * aftY) * sin + x * aftAlong
        ay = aftY * cos + (z * aftX - x * aftZ) * sin + y * aftAlong
        az = aftZ * cos + (x * aftY - y * aftX) * sin + z * aftAlong
      }
      // Rounding must not bend the two axes over days.
      const perHeading = 1 / Math.hypot(hx, hy, hz)
      hx *= perHeading; hy *= perHeading; hz *= perHeading
      const shared = ax * hx + ay * hy + az * hz
      ax -= hx * shared; ay -= hy * shared; az -= hz * shared
      const perAft = 1 / Math.hypot(ax, ay, az)
      ax *= perAft; ay *= perAft; az *= perAft
    }
    headingX = hx; headingY = hy; headingZ = hz; aftX = ax; aftY = ay; aftZ = az
    momentumX += torqueX * step; momentumY += torqueY * step; momentumZ += torqueZ * step
    left -= step
  }
  const heading: Vec3 = [headingX, headingY, headingZ], turnedAft: Vec3 = [aftX, aftY, aftZ], turned = { heading, up: turnedAft }
  const [x, y, z] = localVector(turned, [momentumX, momentumY, momentumZ])
  return { heading, aft: turnedAft, spin: worldVector(turned, [x / acrossKgM2, y / aftKgM2, z / upKgM2]) }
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
