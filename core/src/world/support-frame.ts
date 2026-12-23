import { assertLifecycleFrame, requireLifecycleIds, type LifecycleFrame } from '../characters/run-persistence'
import type { LiveTick } from '../ship/ship-custody'
import { add, cross, sub, type Vec3 } from './vector'

export type Inertial = Extract<LifecycleFrame, { kind: 'open-space' }>
type Rotation = Inertial['orientation']
export type SupportKind = 'ship-local' | 'station-local' | 'wreck-local'

/** Avatar motion expressed in, and relative to, its support. */
export interface SupportedMotion {
  readonly velocity: Vec3
  readonly angularVelocity: Vec3
  readonly orientation: Rotation
}

/** One tick's observation of a station. Its pose is the station-local transform for that tick only. */
export interface StationSupport {
  readonly stationId: string
  readonly tick: LiveTick
  readonly available: boolean
  readonly pose: Inertial
}

function multiply([ax, ay, az, aw]: Rotation, [bx, by, bz, bw]: Rotation): Rotation {
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]
}
const conjugate = ([x, y, z, w]: Rotation): Rotation => [-x, -y, -z, w]
function rotate(rotation: Rotation, [a, b, c]: Vec3): Vec3 {
  const [x, y, z] = multiply(multiply(rotation, [a, b, c, 0]), conjugate(rotation))
  return [x, y, z]
}

function assertInertial(pose: Inertial) {
  assertLifecycleFrame(pose)
  if (pose.kind !== 'open-space') throw Error('Support transform requires an inertial pose')
}

function assertMotion({ velocity, angularVelocity, orientation }: SupportedMotion) {
  if (velocity.length !== 3 || angularVelocity.length !== 3 || orientation.length !== 4 ||
      ![...velocity, ...angularVelocity, ...orientation].every(Number.isFinite) ||
      Math.abs(Math.hypot(...orientation) - 1) > 1e-9) throw Error('Invalid supported motion')
}

/** Change basis using the support's current, already-authorized inertial pose. The physical state is unchanged. */
export function supportTransform(kind: SupportKind, supportId: string, support: Inertial) {
  requireLifecycleIds(supportId)
  assertInertial(support)
  const pose = structuredClone(support)
  const inverse = conjugate(pose.orientation)
  return {
    toLocal(avatar: Inertial) {
      assertInertial(avatar)
      if (avatar.regionId !== pose.regionId || avatar.supportId !== pose.supportId ||
          avatar.gravityModelId !== pose.gravityModelId) throw Error('Support reference frame changed')
      const offset = sub(avatar.position, pose.position)
      // The support's surface moves with its translation and its rotation about its origin.
      const carried = add(pose.velocity, cross(pose.angularVelocity, offset))
      const frame: LifecycleFrame = { version: 1, kind, regionId: pose.regionId, supportId, position: rotate(inverse, offset) }
      const motion: SupportedMotion = {
        velocity: rotate(inverse, sub(avatar.velocity, carried)),
        angularVelocity: rotate(inverse, sub(avatar.angularVelocity, pose.angularVelocity)),
        orientation: multiply(inverse, avatar.orientation),
      }
      assertLifecycleFrame(frame)
      assertMotion(motion)
      return { frame, motion }
    },
    toInertial(frame: LifecycleFrame, motion: SupportedMotion): Inertial {
      assertLifecycleFrame(frame)
      assertMotion(motion)
      if (frame.kind !== kind || frame.supportId !== supportId || frame.regionId !== pose.regionId) {
        throw Error('Local anchor belongs to another support')
      }
      const offset = rotate(pose.orientation, frame.position)
      const avatar: Inertial = { ...pose, position: add(pose.position, offset),
        velocity: add(add(pose.velocity, cross(pose.angularVelocity, offset)), rotate(pose.orientation, motion.velocity)),
        angularVelocity: add(pose.angularVelocity, rotate(pose.orientation, motion.angularVelocity)),
        orientation: multiply(pose.orientation, motion.orientation) }
      assertInertial(avatar)
      return avatar
    },
  }
}

/** Accept a station pose only for the named station, in this region, on this owner tick. */
export function currentStationPose(support: StationSupport | null, stationId: string,
  { regionId, tick }: { readonly regionId: string; readonly tick: LiveTick }) {
  if (!support || support.available !== true || support.stationId !== stationId || support.pose.regionId !== regionId ||
      support.tick.tick !== tick.tick || support.tick.fence !== tick.fence) throw Error('Station support unavailable')
  assertInertial(support.pose)
  return support.pose
}
