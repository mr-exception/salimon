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

/** What a ship-local listener hears of an emitter through the Scout's walls. */
function heardFrom(listener: Point2, emitter: Point2, walls: readonly Entity2D[], level = 1): SoundPosition {
  const rightM = emitter[0] - listener[0]
  return { rightM, distanceM: Math.hypot(rightM, emitter[1] - listener[1]),
    obstruction: walls.some(wall => crossesWall(listener, emitter, wall)) ? .92 : 0, level }
}

/** The machinery that runs in the Scout. */
export type RunningMachinery = Readonly<Record<'core' | 'fabricator' | 'bench' | 'cockpit', boolean>>

const anchored = (name: string) => point(SCOUT_ANCHORS[name]!)

/** The sound of the cabin at a ship-local point. */
export function cabinAcoustics(listener: Point2, inside: boolean, walls: readonly Entity2D[], running: RunningMachinery | null) {
  const from = (name: string, level?: number) => heardFrom(listener, anchored(name), walls, level)
  const door = from('entry')
  if (!inside) {
    // Outside the hull there is no published airborne medium. A door action
    // within reach can be heard through contact with the lock/ramp only.
    return { inside, loops: {} as LoopSources, doorPosition: door.distanceM <= SCOUT_ENTRY_REACH_M
      ? { ...door, level: .38, cutoffHz: 780 } : undefined }
  }
  const loops: LoopSources = running ? {
    scoutCore: running.core ? from('core', .72) : undefined,
    scoutFabricator: running.fabricator ? from('fabricator') : undefined,
    scoutBench: running.bench ? from('bench') : undefined,
    scoutCockpit: running.cockpit ? from('cockpit', .8) : undefined,
    scoutVentilation: running.cockpit ? from('cockpit', .55) : undefined,
  } : {}
  return { inside, loops, doorPosition: door }
}

export function scoutAcoustics(world: TopDownState, session: AcousticSession | null) {
  const anchor = world.entities.find(entity => entity.id === PLAYER_ID)?.anchor
  const inside = anchor?.frame === world.frames.ship.id
  if (!anchor || (!inside && !world.frames.ship.parent)) return { inside, loops: {} as LoopSources, doorPosition: undefined }
  const listener = point(convertAnchor(anchor, world.frames.ship.id, world.frames))
  return cabinAcoustics(listener, inside, world.entities, session && runningMachinery(world, session))
}

function runningMachinery(world: TopDownState, session: AcousticSession): RunningMachinery {
  const { core, fabricator, bench } = session.snapshot
  const paid = session.corePowerTick === world.tick ? session.corePower.drawnJ60 : 0
  const benchCost = bench.job ? benchTickCost(bench.job) : 0
  return {
    core: core.reserveJ60 > 0 || paid > 0,
    fabricator: !!fabricator.job && !fabricator.job.powerPaused && (paid >= FABRICATOR_WATTS || core.reserveJ60 >= FABRICATOR_WATTS),
    bench: !!bench.job && !bench.job.powerPaused && (paid >= benchCost || core.reserveJ60 >= benchCost),
    cockpit: world.cockpit.powered,
  }
}
