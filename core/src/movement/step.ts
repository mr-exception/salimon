import { SCOUT_ENTRY_DOOR, SCOUT_FIXTURES, type Point2 } from './scout-geometry.ts'
import { samplePhysicalSurface, WALK_RADIUS_M, type SurfaceObstacle } from './surface-physics.ts'
import { crossesScoutEntry } from './walking.ts'

/** Planet-fixed positions round to about a nanometre. Contact keeps a wider gap so that
 * rounding can never leave a character inside an obstacle, where a sweep would ignore it. */
export const CONTACT_GAP_M = 1e-6
// Farther than any point of a Scout's walls plus one step.
const scoutNearM = 10

export const minus = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]]
export const plus = (a: Point2, b: Point2): Point2 => [a[0] + b[0], a[1] + b[1]]

/** A Scout as one walking character meets it. Its origin is in that character's own support frame. */
export interface PlacedScout {
  readonly shipId: string
  readonly at: Point2
  readonly closed: boolean
}

export interface WalkSurroundings {
  readonly scouts: readonly PlacedScout[]
  /** Other standing characters, in the same frame. */
  readonly people: readonly SurfaceObstacle[]
  /** The Scout that the character is aboard. */
  readonly aboardId?: string
  /** Where the frame's origin is from the zone centre, and how far from that centre walking is allowed. */
  readonly origin: Point2
  readonly limitM: number
}

export const personObstacle = (id: string, [x, y]: Point2): SurfaceObstacle =>
  ({ id, x, y, halfWidth: WALK_RADIUS_M, halfHeight: WALK_RADIUS_M })

export const scoutSolids = ({ at, closed }: PlacedScout): SurfaceObstacle[] =>
  [...SCOUT_FIXTURES, ...(closed ? [SCOUT_ENTRY_DOOR] : [])]
    .map(fixture => ({ ...fixture, x: fixture.x + at[0], y: fixture.y + at[1] }))

export const touching = ([x, y]: Point2, obstacles: readonly SurfaceObstacle[]) =>
  samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M }, obstacles).collision

/** Move one character through its sweeps. The region owner and the browser's prediction share this step.
 * `crossed` names the Scout whose open aft door the character passed, in either direction. */
export function stepWalk(start: Point2, sweeps: readonly Point2[], { scouts, people, aboardId, origin, limitM }: WalkSurroundings):
  { readonly point: Point2; readonly stopped: boolean; readonly crossed?: PlacedScout } {
  const nearby = scouts.filter(({ at }) => Math.hypot(...minus(at, start)) < scoutNearM)
  const obstacles = [...people, ...nearby.flatMap(scoutSolids)]
  const fromCentre = (point: Point2) => Math.hypot(...plus(origin, point))
  let point = start
  let stopped = false
  for (const motion of sweeps) {
    const length = Math.hypot(...motion)
    if (!length) continue
    const { moveFraction } = samplePhysicalSurface({ x: point[0], y: point[1], radiusM: WALK_RADIUS_M, motion }, obstacles)
    const fraction = moveFraction < 1 ? Math.max(0, moveFraction - CONTACT_GAP_M / length) : 1
    const target = plus(point, [motion[0] * fraction, motion[1] * fraction])
    stopped ||= fraction < 1
    if (fromCentre(target) <= limitM || fromCentre(target) < fromCentre(point)) point = target
    else stopped = true
  }
  if (point[0] === start[0] && point[1] === start[1]) return { point: start, stopped }
  const crossed = nearby.find(({ shipId, at }) => (aboardId === undefined || shipId === aboardId) &&
    crossesScoutEntry(minus(start, at), minus(point, at), aboardId !== undefined))
  return crossed?.closed ? { point: start, stopped: true } : { point, stopped, ...(crossed && { crossed }) }
}
