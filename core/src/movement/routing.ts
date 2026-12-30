import type { Point2 } from './scout-geometry.ts'
import { samplePhysicalSurface, WALK_RADIUS_M, type SurfaceObstacle } from './surface-physics.ts'

export const ROUTE_RANGE_M = 48
const maxSweeps = 4096
const cornerGapM = .04
const clearanceM = .025
const detourM = 8
/** A spot inside something solid leads at most this far away from it. */
export const SNAP_RANGE_M = 2.5
/** Places beside a solid that may be planned for one request. */
const maxPlaces = 8
/** More turns than any real way has. Snapshots carry them. */
export const MAX_WAYPOINTS = 64

const length = (from: Point2, to: Point2) => Math.hypot(to[0] - from[0], to[1] - from[1])

interface Edges { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }
/** The box that the centre of a walking character stays out of. */
const around = ({ x, y, halfWidth, halfHeight }: SurfaceObstacle, gapM: number): Edges =>
  ({ left: x - halfWidth - gapM, right: x + halfWidth + gapM, top: y - halfHeight - gapM, bottom: y + halfHeight + gapM })

/** Tells which places are connected with the start at all, by filling the cells between the edges of all solids.
 * It is much cheaper than a search that has to fail. */
function connectedWith(start: Point2, obstacles: readonly SurfaceObstacle[]): (point: Point2) => boolean {
  const boxes = obstacles.map(solid => around(solid, WALK_RADIUS_M))
  const lines = (values: number[]) => [...new Set(values)].sort((a, b) => a - b)
  const xs = lines(boxes.flatMap(({ left, right }) => [left, right])), ys = lines(boxes.flatMap(({ top, bottom }) => [top, bottom]))
  const columns = xs.length + 1, rows = ys.length + 1
  /** The number of lines at or before a value, which is also the cell after them. */
  const after = (sorted: readonly number[], value: number) => {
    let low = 0, high = sorted.length
    while (low < high) { const middle = (low + high) >> 1; if (sorted[middle]! <= value) low = middle + 1; else high = middle }
    return low
  }
  const cellOf = ([x, y]: Point2) => after(ys, y) * columns + after(xs, x)
  const closed = new Uint8Array(columns * rows), reached = new Uint8Array(columns * rows)
  for (const { left, right, top, bottom } of boxes) {
    const from = after(xs, left), to = after(xs, right)
    for (let row = after(ys, top); row < after(ys, bottom); row++) closed.fill(1, row * columns + from, row * columns + to)
  }
  // Whoever stands against something solid can still leave.
  const waiting = [cellOf(start)]
  reached[waiting[0]!] = 1
  while (waiting.length) {
    const cell = waiting.pop()!, column = cell % columns
    for (const next of [column ? cell - 1 : -1, column < columns - 1 ? cell + 1 : -1, cell - columns, cell + columns]) {
      if (next < 0 || next >= closed.length || closed[next] || reached[next]) continue
      reached[next] = 1
      waiting.push(next)
    }
  }
  return point => reached[cellOf(point)] === 1
}

/** Everything that one request may ask: a walk to one place, or to the first of several that will do. */
function openSearch(start: Point2, targets: readonly Point2[], solids: readonly SurfaceObstacle[], permitted: (point: Point2) => boolean) {
  const low = start.map((value, axis) => Math.min(value, ...targets.map(target => target[axis]!)) - detourM)
  const high = start.map((value, axis) => Math.max(value, ...targets.map(target => target[axis]!)) + detourM)
  // Every waypoint lies in this corridor, so a box that cannot reach into it never matters.
  const obstacles = solids.filter(solid => {
    const { left, right, top, bottom } = around(solid, WALK_RADIUS_M + clearanceM)
    return right > low[0]! && left < high[0]! && bottom > low[1]! && top < high[1]!
  })
  const collides = ([x, y]: Point2) => samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M + clearanceM }, obstacles).collision
  const clear = (point: Point2) => permitted(point) && !collides(point)
  const inCorridor = (point: Point2) => point.every((value, axis) => value >= low[axis]! && value <= high[axis]!)
  let sweeps = 0, planned = 0
  const open = ([x, y]: Point2, to: Point2) => ++sweeps <= maxSweeps &&
    samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M, motion: [to[0] - x, to[1] - y] }, obstacles).moveFraction === 1
  let corners: readonly Point2[] | undefined
  let filled: ((point: Point2) => boolean) | undefined
  const connected = (point: Point2) => (filled ??= connectedWith(start, obstacles))(point)

  /** Shortest walk to a clear place. */
  function walkTo(goal: Point2): readonly Point2[] | null {
    if (open(start, goal)) return [goal]
    corners ??= obstacles.flatMap(solid => {
      const { left, right, top, bottom } = around(solid, WALK_RADIUS_M + cornerGapM)
      return ([[left, top], [left, bottom], [right, top], [right, bottom]] as const).filter(corner => inCorridor(corner) && clear(corner))
    })
    const nodes = [start, goal, ...corners]
    const costs = nodes.map(() => Infinity)
    const previous = nodes.map(() => 0)
    const closed = new Set<number>()
    costs[0] = 0
    while (sweeps <= maxSweeps) {
      let best = -1, estimate = Infinity
      for (const [index, node] of nodes.entries()) {
        const total = costs[index]! + length(node, goal)
        if (!closed.has(index) && total < estimate) { best = index; estimate = total }
      }
      if (best < 0) return null
      if (best === 1) {
        const route: Point2[] = []
        for (let index = 1; index; index = previous[index]!) route.unshift(nodes[index]!)
        return route.length <= MAX_WAYPOINTS ? route : null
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

  /** Walk to the nearest place beside a point inside something solid. */
  function walkBeside(target: Point2, accepted: (point: Point2) => boolean = () => true): readonly Point2[] | null {
    // The nearest free place has each coordinate either from the request itself or from an edge of something solid.
    const near = (value: number, axis: 0 | 1) => Math.abs(value - target[axis]) <= SNAP_RANGE_M
    const edges = obstacles.map(solid => around(solid, WALK_RADIUS_M + cornerGapM))
    const xs = [...new Set([target[0], ...edges.flatMap(({ left, right }) => [left, right])])].filter(x => near(x, 0))
    const ys = [...new Set([target[1], ...edges.flatMap(({ top, bottom }) => [top, bottom])])].filter(y => near(y, 1))
    // Rounding must not decide between places that are equally near.
    const away = (place: Point2) => Math.round(length(place, target) * 1e6)
    const places = xs.flatMap(x => ys.map((y): Point2 => [x, y])).filter(place => away(place) <= SNAP_RANGE_M * 1e6 && inCorridor(place))
      .sort((a, b) => away(a) - away(b) || a[0] - b[0] || a[1] - b[1])
    let found: { readonly route: readonly Point2[]; readonly awayM: number; readonly walkM: number } | undefined
    for (const place of places) {
      const awayM = away(place)
      if (planned >= maxPlaces || found && awayM > found.awayM) break
      if (!connected(place) || !accepted(place) || !clear(place)) continue
      planned++
      const route = walkTo(place)
      if (!route) continue
      const walkM = route.reduce((sum, point, index) => sum + length(route[index - 1] ?? start, point), 0)
      if (!found || walkM < found.walkM - 1e-6) found = { route, awayM, walkM }
    }
    return found?.route ?? null
  }

  return {
    collides, walkTo, walkBeside,
    /** Walk to the first of several places that is free and can be reached. */
    walkToAny(places: readonly Point2[], accepted: (point: Point2) => boolean): readonly Point2[] | null {
      for (const place of places) {
        if (planned >= maxPlaces) return null
        if (!accepted(place) || !clear(place) || !connected(place)) continue
        planned++
        const route = walkTo(place)
        if (route) return route
      }
      return null
    },
  }
}

/** Shortest walk around solid boxes, through their corners. Returns the waypoints after the start, or null when the
 * destination is out of range or cannot be reached within the search budget. A destination inside something solid
 * leads to the nearest place beside it that can be reached, which is then the last waypoint. Of equally near
 * places the one with the shorter walk counts. Equal inputs always give the same route. */
export function planRoute(start: Point2, destination: Point2, solids: readonly SurfaceObstacle[],
  permitted: (point: Point2) => boolean = () => true): readonly Point2[] | null {
  if (!(length(start, destination) <= ROUTE_RANGE_M)) return null
  const { collides, walkTo, walkBeside } = openSearch(start, [destination], solids, permitted)
  return collides(destination) ? walkBeside(destination) : permitted(destination) ? walkTo(destination) : null
}

/** Where to stand for using something. */
export interface Approach {
  /** Places that would do, the best one first. */
  readonly places: readonly Point2[]
  /** Otherwise the nearest place beside this point. */
  readonly beside?: Point2
  /** Whether the thing can really be used from a place. */
  accepted(place: Point2): boolean
}

/** Walk to a place from which something can be used, within the same limits as any other walk. Whoever stands well needs no step. */
export function planApproach(start: Point2, { places, beside, accepted }: Approach, solids: readonly SurfaceObstacle[],
  permitted: (point: Point2) => boolean = () => true): readonly Point2[] | null {
  if (accepted(start)) return []
  const inRange = (place: Point2) => length(start, place) <= ROUTE_RANGE_M
  const targets = [...places, ...beside ? [beside] : []].filter(inRange)
  if (!targets.length) return null
  const search = openSearch(start, targets, solids, permitted)
  return search.walkToAny(places.filter(inRange), accepted) ?? (beside && inRange(beside) ? search.walkBeside(beside, accepted) : null)
}
