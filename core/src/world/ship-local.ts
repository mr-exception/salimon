import { assertLifecycleFrame, requireLifecycleIds, type LifecycleFrame } from '../characters/run-persistence'
import { add, cross, scale, sub, type Vec3 } from './vector'

type Inertial = Extract<LifecycleFrame, { kind: 'open-space' }>
type Rotation = Inertial['orientation']

function rotate([x, y, z, w]: Rotation, position: Vec3): Vec3 {
  const axis: Vec3 = [x, y, z]
  const twiceCross = scale(cross(axis, position), 2)
  return add(position, add(scale(twiceCross, w), cross(axis, twiceCross)))
}

/** Change basis using a current, already-authorized ship pose in the requested inertial frame. */
export function shipLocalGeometry(shipId: string, pose: Inertial) {
  requireLifecycleIds(shipId)
  assertLifecycleFrame(pose)
  if (pose.kind !== 'open-space') throw Error('Ship geometry requires an inertial pose')
  const origin = [...pose.position] as Vec3
  const orientation = [...pose.orientation] as Rotation
  const { regionId, supportId } = pose
  const [x, y, z, w] = orientation
  return {
    toInertial(anchor: LifecycleFrame) {
      assertLifecycleFrame(anchor)
      if (anchor.regionId !== regionId || anchor.kind !== 'ship-local' || anchor.supportId !== shipId) {
        throw Error('Ship-local anchor belongs to another support')
      }
      const positionM = add(origin, rotate(orientation, anchor.position))
      if (!positionM.every(Number.isFinite)) throw Error('Invalid inertial position')
      return { regionId, frameId: supportId, positionM }
    },
    toLocal(point: { readonly regionId: string; readonly frameId: string; readonly positionM: Vec3 }): LifecycleFrame {
      if (point.regionId !== regionId || point.frameId !== supportId || !Array.isArray(point.positionM) ||
          point.positionM.length !== 3 || ![...point.positionM].every(Number.isFinite)) {
        throw Error('Invalid current inertial point')
      }
      const frame = { version: 1, kind: 'ship-local', regionId, supportId: shipId,
        position: rotate([-x, -y, -z, w], sub(point.positionM, origin)) } as const
      assertLifecycleFrame(frame)
      return frame
    },
  }
}
