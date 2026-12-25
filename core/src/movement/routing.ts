import type { Point2 } from './scout-geometry.ts'
import { samplePhysicalSurface, WALK_RADIUS_M, type SurfaceObstacle } from './surface-physics.ts'

export const ROUTE_RANGE_M = 48
const maxSweeps = 4096
const cornerGapM = .04
const clearanceM = .025
const detourM = 8

const length = (from: Point2, to: Point2) => Math.hypot(to[0] - from[0], to[1] - from[1])

/** Shortest walk around solid boxes, through their corners. Returns the waypoints after the start,
 * or null when the destination is blocked, out of range or beyond the search budget.
 * Equal inputs always give the same route. */
export function planRoute(start: Point2, destination: Point2, solids: readonly SurfaceObstacle[],
  permitted: (point: Point2) => boolean = () => true): readonly Point2[] | null {
  if (!(length(start, destination) <= ROUTE_RANGE_M)) return null
  const low = start.map((value, axis) => Math.min(value, destination[axis]!) - detourM)
  const high = start.map((value, axis) => Math.max(value, destination[axis]!) + detourM)
  // Every waypoint lies in this corridor, so a box that cannot reach into it never matters.
  const obstacles = solids.filter(({ x, y, halfWidth, halfHeight }) => {
    const [w, h] = [halfWidth + WALK_RADIUS_M + clearanceM, halfHeight + WALK_RADIUS_M + clearanceM]
    return x + w > low[0]! && x - w < high[0]! && y + h > low[1]! && y - h < high[1]!
  })
  const clear = ([x, y]: Point2) => permitted([x, y]) &&
    !samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M + clearanceM }, obstacles).collision
  if (!clear(destination)) return null
  let sweeps = 0
  const open = ([x, y]: Point2, to: Point2) => ++sweeps <= maxSweeps &&
    samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M, motion: [to[0] - x, to[1] - y] }, obstacles).moveFraction === 1
  if (open(start, destination)) return [destination]
  const inCorridor = (point: Point2) => point.every((value, axis) => value >= low[axis]! && value <= high[axis]!)
  const nodes: Point2[] = [start, destination]
  for (const { x, y, halfWidth, halfHeight } of obstacles) for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const corner: Point2 = [x + sx * (halfWidth + WALK_RADIUS_M + cornerGapM), y + sy * (halfHeight + WALK_RADIUS_M + cornerGapM)]
    if (inCorridor(corner) && clear(corner)) nodes.push(corner)
  }
  const costs = nodes.map(() => Infinity)
  const previous = nodes.map(() => 0)
  const closed = new Set<number>()
  costs[0] = 0
  while (sweeps <= maxSweeps) {
    let best = -1, estimate = Infinity
    for (const [index, node] of nodes.entries()) {
      const total = costs[index]! + length(node, destination)
      if (!closed.has(index) && total < estimate) { best = index; estimate = total }
    }
    if (best < 0) return null
    if (best === 1) {
      const route: Point2[] = []
      for (let index = 1; index; index = previous[index]!) route.unshift(nodes[index]!)
      return route
    }
    closed.add(best)
    for (const [index, node] of nodes.entries()) {
      const cost = costs[best]! + length(nodes[best]!, node)
      if (!closed.has(index) && cost < costs[index]! && open(nodes[best]!, node)) {
        costs[index] = cost
        previous[index] = best
      }
    }
  }
  return null
}
