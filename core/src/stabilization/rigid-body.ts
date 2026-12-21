import { add, cross, dot, length, normal, rotateVector, scale, sub, type Vec3 } from '../world/vector.ts'

export const stepSeconds = 1 / 60
export const zero: Vec3 = [0, 0, 0]
export type Axes = { readonly heading: Vec3; readonly up: Vec3 }
export interface Body extends Axes {
  readonly positionM: Vec3
  readonly velocityMps: Vec3
  readonly omega: Vec3
  readonly massKg: number
  readonly inertiaKgM2: Vec3
}
export interface Wrench {
  readonly forceN: Vec3
  readonly torqueNm: Vec3
}

export function checkedVector(vector: Vec3): Vec3 {
  if (!Array.isArray(vector) || vector.length !== 3 || !vector.every(Number.isFinite)) throw Error('Invalid stabilization vector')
  return vector
}

export function checkAxes({ heading, up }: Axes) {
  checkedVector(heading)
  checkedVector(up)
  if (Math.abs(length(heading) - 1) > 1e-8 || Math.abs(length(up) - 1) > 1e-8 ||
      Math.abs(dot(heading, up)) > 1e-8) throw Error('Invalid stabilization axes')
}

export function localVector(axes: Axes, vector: Vec3): Vec3 {
  return [dot(cross(axes.up, axes.heading), vector), dot(axes.up, vector), dot(axes.heading, vector)]
}

export function worldVector(axes: Axes, vector: Vec3): Vec3 {
  return add(add(scale(cross(axes.up, axes.heading), vector[0]), scale(axes.up, vector[1])), scale(axes.heading, vector[2]))
}

export function attitudeError(current: Axes, wanted: Axes) {
  const turn = cross(current.heading, wanted.heading)
  const sin = length(turn)
  const angle = Math.atan2(sin, dot(current.heading, wanted.heading))
  const axis = sin > 1e-12 ? normal(turn) : current.up
  const alignedUp = rotateVector(current.up, axis, angle)
  const roll = Math.atan2(dot(wanted.heading, cross(alignedUp, wanted.up)), dot(alignedUp, wanted.up))
  return add(scale(axis, angle), scale(wanted.heading, roll))
}

const times = (a: Vec3, b: Vec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]]
const divide = (a: Vec3, b: Vec3): Vec3 => [a[0] / b[0], a[1] / b[1], a[2] / b[2]]

export function checkBody(body: Body) {
  checkAxes(body)
  for (const vector of [body.positionM, body.velocityMps, body.omega, body.inertiaKgM2]) checkedVector(vector)
  if (!Number.isFinite(body.massKg) || body.massKg <= 0 ||
      !body.inertiaKgM2.every(moment => moment > 0) || body.inertiaKgM2.some((moment, index, moments) =>
        moment > moments[(index + 1) % 3]! + moments[(index + 2) % 3]!)) throw Error('Invalid stabilization body inertia')
}

export function torqueForAngularAcceleration(body: Body, acceleration: Vec3): Vec3 {
  const omega = localVector(body, body.omega)
  return checkedVector(worldVector(body, add(times(body.inertiaKgM2, localVector(body, acceleration)),
    cross(omega, times(body.inertiaKgM2, omega)))))
}

/** Convert an unmet world-frame torque into one tick of angular rate error. */
export function rateDeficit(body: Body, torque: Vec3) {
  return length(divide(localVector(body, torque), body.inertiaKgM2)) * stepSeconds
}

/** Advance one shared tick. Wrenches are expressed in the body's inertial frame. */
export function advanceRemoteBody(body: Body, actuator: Wrench, external: Wrench): Body {
  checkBody(body)
  const moment = localVector(body, checkedVector(add(actuator.torqueNm, external.torqueNm)))
  const openingOmega = localVector(body, body.omega)
  const derivative = divide(sub(moment, cross(openingOmega, times(body.inertiaKgM2, openingOmega))), body.inertiaKgM2)
  const omega = checkedVector(add(body.omega, scale(worldVector(body, derivative), stepSeconds)))
  const meanOmega = scale(add(body.omega, omega), 0.5)
  const heading = rotateVector(body.heading, meanOmega, stepSeconds)
  const up = rotateVector(body.up, meanOmega, stepSeconds)
  const velocityMps = add(body.velocityMps, scale(add(actuator.forceN, external.forceN), stepSeconds / body.massKg))
  const next = { ...body, heading, up, omega, velocityMps,
    positionM: add(body.positionM, scale(add(body.velocityMps, velocityMps), 0.5 * stepSeconds)) }
  checkBody(next)
  return next
}
