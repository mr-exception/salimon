import { assertLifecycleFrame, requireLifecycleIds, type LifecycleFrame } from '../characters/run-persistence'
import { verifyShipTick, type LiveTick } from '../ship/ship-custody'

type Vector = LifecycleFrame['position']

export interface DockPortSample {
  readonly regionId: string
  readonly frameId: string
  readonly tick: LiveTick
  readonly bodyId: string
  readonly portId: string
  readonly bodyKind: 'ship' | 'station' | 'wreck'
  readonly operational: boolean
  readonly occupied: boolean
  readonly interfaceId: string
  readonly positionM: Vector
  // The velocity at the port, including the body's angular contribution at this offset.
  readonly pointVelocityMps: Vector
  readonly angularVelocityRadS: Vector
  readonly outward: Vector
  readonly up: Vector
}

export interface DockContactLimits {
  readonly separationM: number
  readonly relativeSpeedMps: number
  readonly relativeRotationRadS: number
  readonly axisErrorRad: number
  readonly rollErrorRad: number
}

export interface DockPortMount extends Pick<DockPortSample, 'tick' | 'bodyId' | 'portId' | 'bodyKind' |
  'operational' | 'occupied' | 'interfaceId'> {
  readonly body: Extract<LifecycleFrame, { kind: 'open-space' }>
  readonly localOffsetM: Vector
  readonly localOutward: Vector
  readonly localUp: Vector
}

const add = (a: Vector, b: Vector): Vector => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const cross = (a: Vector, b: Vector): Vector =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const scale = (value: Vector, factor: number): Vector =>
  [value[0] * factor, value[1] * factor, value[2] * factor]
const finiteVector = (value: Vector) =>
  Array.isArray(value) && value.length === 3 && [...value].every(Number.isFinite)

const subtract = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const length = (vector: Vector) => Math.hypot(...vector)
const angle = (a: Vector, b: Vector) => Math.atan2(length(cross(a, b)), dot(a, b))

function validateSample(port: DockPortSample) {
  requireLifecycleIds(port.regionId, port.frameId, port.bodyId, port.portId, port.interfaceId)
  verifyShipTick(port.tick)
  const vectors = [port.positionM, port.pointVelocityMps, port.angularVelocityRadS, port.outward, port.up]
  if (vectors.some(vector => !finiteVector(vector)) ||
      Math.abs(length(port.outward) - 1) > 1e-10 || Math.abs(length(port.up) - 1) > 1e-10 ||
      Math.abs(dot(port.outward, port.up)) > 1e-10) throw Error('Invalid docking port geometry')
  if (!['ship', 'station', 'wreck'].includes(port.bodyKind) || typeof port.operational !== 'boolean' ||
      typeof port.occupied !== 'boolean') throw Error('Invalid docking port state')
}

/** Measure a rigid mount from the world owner's current body state and authored port geometry. */
export function sampleDockPort(mount: DockPortMount): DockPortSample {
  const { body, localOffsetM, localOutward, localUp, ...identity } = mount
  assertLifecycleFrame(body)
  if (body.kind !== 'open-space' || ![localOffsetM, localOutward, localUp].every(finiteVector)) {
    throw Error('Invalid docking mount')
  }
  const [x, y, z, w] = body.orientation
  const axis: Vector = [x, y, z]
  const rotate = (local: Vector) => {
    const tangent = scale(cross(axis, local), 2)
    return add(local, add(scale(tangent, w), cross(axis, tangent)))
  }
  const offset = rotate(localOffsetM)
  const sample: DockPortSample = {
    ...identity, regionId: body.regionId, frameId: body.supportId,
    positionM: add(body.position, offset), pointVelocityMps: add(body.velocity, cross(body.angularVelocity, offset)),
    angularVelocityRadS: body.angularVelocity, outward: rotate(localOutward), up: rotate(localUp),
  }
  validateSample(sample)
  return sample
}

/** A geometric gate for two fresh owner-measured samples. The caller must separately authorize and commit docking. */
export function measureDockContact(a: DockPortSample, b: DockPortSample, limits: DockContactLimits) {
  validateSample(a)
  validateSample(b)
  const { separationM, relativeSpeedMps, relativeRotationRadS, axisErrorRad, rollErrorRad } = limits
  if ([separationM, relativeSpeedMps, relativeRotationRadS, axisErrorRad, rollErrorRad]
    .some(limit => !Number.isFinite(limit) || limit < 0) || axisErrorRad > Math.PI || rollErrorRad > Math.PI) {
    throw Error('Invalid docking contact limits')
  }
  if (a.regionId !== b.regionId || a.frameId !== b.frameId || a.tick.tick !== b.tick.tick || a.tick.fence !== b.tick.fence) {
    return { eligible: false, reason: 'observation-changed' } as const
  }
  if (a.bodyId === b.bodyId || a.bodyKind === 'wreck' || b.bodyKind === 'wreck' || !a.operational || !b.operational ||
      a.occupied || b.occupied || a.interfaceId !== b.interfaceId) {
    return { eligible: false, reason: 'port-unavailable' } as const
  }

  const outward = b.outward
  const measurements = {
    separationM: length(subtract(a.positionM, b.positionM)),
    relativeSpeedMps: length(subtract(a.pointVelocityMps, b.pointVelocityMps)),
    relativeRotationRadS: length(subtract(a.angularVelocityRadS, b.angularVelocityRadS)),
    axisErrorRad: angle(a.outward, [-outward[0], -outward[1], -outward[2]]),
    rollErrorRad: angle(a.up, b.up),
  }
  const eligible = measurements.separationM <= separationM && measurements.relativeSpeedMps <= relativeSpeedMps &&
    measurements.relativeRotationRadS <= relativeRotationRadS && measurements.axisErrorRad <= axisErrorRad &&
    measurements.rollErrorRad <= rollErrorRad
  return eligible ? { eligible, measurements } as const : { eligible, reason: 'contact-envelope', measurements } as const
}
