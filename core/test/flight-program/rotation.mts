import { cross, dot, length, normal, rotateVector, scale, type Vec3 } from '../../../client/src/math.ts'

export const dt = 1 / 60
const accelerationLimit = 2
const speedLimit = 1
const fullWatts = 1200
export const alignmentTolerance = 1e-8
const stationary: Vec3 = [0, 0, 0]

export interface Rotation {
  readonly heading: Vec3
  readonly up: Vec3
  readonly omega: Vec3
}

export interface Turn {
  readonly axis: Vec3
  readonly halfTicks: number
  readonly acceleration: number
  readonly step: number
}

export interface AngularAction {
  readonly axis: Vec3
  readonly endOmega: Vec3
  readonly watts: number
}

export function coastRotation(rotation: Rotation): Rotation {
  return applyRotation(rotation, { axis: normal(rotation.omega), endOmega: rotation.omega, watts: 0 })
}

export function rotateToward(rotation: Rotation, target: Vec3): Turn | undefined {
  const perpendicular = cross(rotation.heading, target)
  const angle = Math.atan2(length(perpendicular), dot(rotation.heading, target))
  if (angle <= alignmentTolerance) return undefined
  // Every vector perpendicular to the heading is a valid axis at 180°.
  const axis = length(perpendicular) > 1e-14 ? normal(perpendicular) : rotation.up
  const halfTicks = Math.ceil(Math.max(Math.sqrt(angle / accelerationLimit), angle / speedLimit) / dt)
  return { axis, halfTicks, acceleration: angle / (halfTicks * dt) ** 2, step: 0 }
}

export function turnAction(turn: Turn): AngularAction {
  const next = turn.step + 1
  const speed = Math.min(next, 2 * turn.halfTicks - next) * dt * turn.acceleration
  return { axis: turn.axis, endOmega: scale(turn.axis, speed),
    watts: Math.ceil(fullWatts * turn.acceleration / accelerationLimit) }
}

export function brakeRotation(rotation: Rotation): AngularAction | undefined {
  const speed = length(rotation.omega)
  if (speed === 0) return undefined
  const delta = Math.min(speed, accelerationLimit * dt)
  const axis = normal(rotation.omega)
  return { axis, endOmega: delta === speed ? stationary : scale(axis, speed - delta),
    watts: Math.ceil(fullWatts * delta / (accelerationLimit * dt)) }
}

export function applyRotation(rotation: Rotation, action: AngularAction): Rotation {
  // Angular velocity is measured in the inertial fixture frame. Planned
  // turns and paid settling both use one axis during a tick.
  const averageSpeed = (dot(rotation.omega, action.axis) + dot(action.endOmega, action.axis)) / 2
  const angle = averageSpeed * dt
  return { omega: action.endOmega,
    heading: normal(rotateVector(rotation.heading, action.axis, angle)),
    up: normal(rotateVector(rotation.up, action.axis, angle)) }
}
