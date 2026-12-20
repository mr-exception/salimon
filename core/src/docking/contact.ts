import { requireLifecycleIds, type LifecycleFrame } from '../characters/run-persistence'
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

const subtract = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const length = (vector: Vector) => Math.hypot(...vector)
const angle = (a: Vector, b: Vector) => Math.atan2(Math.hypot(a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]), dot(a, b))

function validateSample(port: DockPortSample) {
  requireLifecycleIds(port.regionId, port.frameId, port.bodyId, port.portId, port.interfaceId)
  verifyShipTick(port.tick)
  const vectors = [port.positionM, port.pointVelocityMps, port.angularVelocityRadS, port.outward, port.up]
  if (vectors.some(vector => !Array.isArray(vector) || vector.length !== 3 || ![...vector].every(Number.isFinite)) ||
      Math.abs(length(port.outward) - 1) > 1e-10 || Math.abs(length(port.up) - 1) > 1e-10 ||
      Math.abs(dot(port.outward, port.up)) > 1e-10) throw Error('Invalid docking port geometry')
  if (!['ship', 'station', 'wreck'].includes(port.bodyKind) || typeof port.operational !== 'boolean' ||
      typeof port.occupied !== 'boolean') throw Error('Invalid docking port state')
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
