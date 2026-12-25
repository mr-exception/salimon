import { WALK_SPEED_MPS } from '../../../core/src/movement/walking.ts'
import type { OnlineCharacter, Spot } from './world.ts'

/** Slower drift is a correction, not a step. */
const minimumSpeedMps = WALK_SPEED_MPS / 5
/** Nobody walks this fast. The spot moved to other axes or to another place. */
const relocationMps = WALK_SPEED_MPS * 20
/** A late snapshot holds a character still for a moment. Its walk continues through that. */
const pauseMs = 150

interface Step {
  readonly spot: Spot
  readonly atMs: number
  readonly movedAtMs: number
  readonly facing: number
}

/** Reads from drawn movement which way each character faces, because snapshots do not say it. */
export class Gait {
  private readonly steps = new Map<string, Step>()

  follow(id: string, spot: Spot, posture: OnlineCharacter['posture'], nowMs: number) {
    const last = this.steps.get(id)
    let facing = last?.facing ?? 0
    let movedAtMs = last?.movedAtMs ?? -Infinity
    if (posture !== 'standing') {
      // The chair and the pod both point to the bow.
      facing = 0
      movedAtMs = -Infinity
    } else if (last?.spot.space === spot.space && nowMs > last.atMs) {
      const [x, y] = [spot.point[0] - last.spot.point[0], spot.point[1] - last.spot.point[1]]
      const speedMps = Math.hypot(x, y) / (nowMs - last.atMs) * 1000
      if (speedMps >= minimumSpeedMps && speedMps < relocationMps) {
        movedAtMs = nowMs
        facing = Math.atan2(x, -y)
      }
    }
    this.steps.set(id, { spot, atMs: nowMs, movedAtMs, facing })
    return { facing, walking: nowMs - movedAtMs < pauseMs }
  }

  /** Forget everyone who is no longer in view. */
  keep(present: { has(id: string): boolean }) {
    for (const id of this.steps.keys()) if (!present.has(id)) this.steps.delete(id)
  }
}
