import { ORIGIN, relativeM } from '../coordinates.ts'
import { SCOUT_ANCHORS, SCOUT_ENTRY_REACH_M } from '../scoutLayout.ts'
import { convertAnchor, type Anchor, type Point2 } from '../topDownFrames.ts'
import { PLAYER_ID, type Entity2D, type TopDownState } from '../topDownRuntime.ts'
import { FABRICATOR_WATTS } from '../scoutFabricator.ts'
import { benchTickCost } from '../gearBench.ts'
import type { ResourceSession } from '../resourceSession.ts'
import type { LoopSources, SoundPosition } from './audioManager.ts'

type AcousticSession = Pick<ResourceSession, 'snapshot' | 'corePower' | 'corePowerTick'>
const point = (anchor: Anchor): Point2 => {
  const [x, y] = relativeM(anchor.point, ORIGIN)
  return [x, y]
}

function crossesWall(listener: Point2, emitter: Point2, wall: Entity2D): boolean {
  if (wall.appearance !== 'wall' || !wall.footprint) return false
  const center = point(wall.anchor)
  const radius = [wall.footprint.halfWidth, wall.footprint.halfHeight]
  let near = 0, far = 1
  for (const axis of [0, 1] as const) {
    const start = listener[axis], delta = emitter[axis] - start
    const low = center[axis] - radius[axis]!, high = center[axis] + radius[axis]!
    if (Math.abs(delta) < 1e-8) {
      if (start < low || start > high) return false
      continue
    }
    const t0 = (low - start) / delta, t1 = (high - start) / delta
    near = Math.max(near, Math.min(t0, t1))
    far = Math.min(far, Math.max(t0, t1))
    if (near > far) return false
  }
  return far > 0 && near < 1
}

export function scoutAcoustics(world: TopDownState, session: AcousticSession | null) {
  const anchor = world.entities.find(entity => entity.id === PLAYER_ID)?.anchor
  const inside = anchor?.frame === world.frames.ship.id
  const quiet = { inside, loops: {} as LoopSources, doorPosition: undefined as SoundPosition | undefined }
  if (!anchor || (!inside && !world.frames.ship.parent)) return quiet
  const listener = point(convertAnchor(anchor, world.frames.ship.id, world.frames))
  const position = (emitterAnchor: Anchor, level = 1): SoundPosition => {
    const emitter = point(emitterAnchor)
    const rightM = emitter[0] - listener[0]
    return { rightM, distanceM: Math.hypot(rightM, emitter[1] - listener[1]),
      obstruction: world.entities.some(wall => crossesWall(listener, emitter, wall)) ? .92 : 0, level }
  }
  const door = position(SCOUT_ANCHORS.entry!)
  if (!inside) {
    // Outside the hull there is no published airborne medium. A door action
    // within reach can be heard through contact with the lock/ramp only.
    return { ...quiet, doorPosition: door.distanceM <= SCOUT_ENTRY_REACH_M
      ? { ...door, level: .38, cutoffHz: 780 } : undefined }
  }
  if (!session) return { ...quiet, doorPosition: door }
  const { core, fabricator, bench } = session.snapshot
  const paid = session.corePowerTick === world.tick ? session.corePower.drawnJ60 : 0
  const fabricating = !!fabricator.job && !fabricator.job.powerPaused && (paid >= FABRICATOR_WATTS || core.reserveJ60 >= FABRICATOR_WATTS)
  const benchCost = bench.job ? benchTickCost(bench.job) : 0
  const benchWorking = !!bench.job && !bench.job.powerPaused && (paid >= benchCost || core.reserveJ60 >= benchCost)
  const loops: LoopSources = {
    scoutCore: core.reserveJ60 > 0 || paid > 0 ? position(SCOUT_ANCHORS.core!, .72) : undefined,
    scoutFabricator: fabricating ? position(SCOUT_ANCHORS.fabricator!) : undefined,
    scoutBench: benchWorking ? position(SCOUT_ANCHORS.bench!) : undefined,
    scoutCockpit: world.cockpit.powered ? position(SCOUT_ANCHORS.cockpit!, .8) : undefined,
    scoutVentilation: world.cockpit.powered ? position(SCOUT_ANCHORS.cockpit!, .55) : undefined,
  }
  return { inside, loops, doorPosition: door }
}
