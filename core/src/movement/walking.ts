import { SCOUT_ENTRY_HALF_DEPTH_M, SCOUT_ENTRY_HALF_WIDTH_M, SCOUT_POINTS, type Point2 } from './scout-geometry.ts'
import { WALK_RADIUS_M } from './surface-physics.ts'

export const WALK_STEP_S = 1 / 60
export const WALK_SPEED_MPS = 2.4

/** One fixed step of walking. Diagonal input is no faster than a single axis. */
export function walkDisplacement([x, y]: Point2, speedMultiplier = 1): Point2 {
  if (![x, y].every(Number.isFinite)) throw new RangeError('Expected finite movement')
  const length = Math.hypot(x, y)
  const scale = length > 0 ? WALK_SPEED_MPS * speedMultiplier * WALK_STEP_S / Math.max(1, length) : 0
  return [x * scale, y * scale]
}

/** Direct input sweeps each axis in turn, so a character slides along an obstacle. */
export const slidingSweeps = ([x, y]: Point2): readonly Point2[] => [[x, 0], [0, y]]

const fromEntry = ([x, y]: Point2): Point2 => {
  const depth = y - SCOUT_POINTS.entry[1]
  // One nanometre avoids round-trip transform noise at the exact plane.
  return [x - SCOUT_POINTS.entry[0], Math.abs(depth) < 1e-9 ? 0 : depth]
}

/** Whether a swept ship-local move passes the aft threshold through its open aperture.
 * Approaching any other hull edge never boards the ship. The threshold between two docked ships lies `beyondM` the door. */
export function crossesScoutEntry(before: Point2, after: Point2, aboard: boolean, beyondM = 0): boolean {
  const [ax, ay] = fromEntry([before[0], before[1] - beyondM])
  const [bx, by] = fromEntry([after[0], after[1] - beyondM])
  if (aboard ? !(ay <= 0 && by > 0) : !(ay >= 0 && by < 0)) return false
  const crossingX = ax + (bx - ax) * (-ay / (by - ay))
  return Math.abs(crossingX) <= SCOUT_ENTRY_HALF_WIDTH_M - WALK_RADIUS_M
}

/** The aft door never closes through someone standing across the threshold. */
export function occupiesScoutEntry(point: Point2): boolean {
  return Math.abs(point[0] - SCOUT_POINTS.entry[0]) < SCOUT_ENTRY_HALF_WIDTH_M + WALK_RADIUS_M &&
    Math.abs(point[1] - SCOUT_POINTS.entry[1]) < SCOUT_ENTRY_HALF_DEPTH_M + WALK_RADIUS_M
}
