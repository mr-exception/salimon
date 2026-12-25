import { SCOUT_ENTRY_DOOR, SCOUT_ENTRY_HALF_DEPTH_M, SCOUT_FIXTURES, SCOUT_LOCKER, SCOUT_PORT_M, type Point2 } from './scout-geometry.ts'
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
  /** The utility locker is built. */
  readonly locker?: boolean
  /** Quarter turns of its own axes. Two docked Scouts are aft to aft, so the axes of one point the other way in those of the other.
   * On a station, a Scout is turned by the side of its port. */
  readonly turned?: 1 | 2 | 3
}
export type Placing = Pick<PlacedScout, 'at' | 'turned'>
/** Where a docked Scout is in the axes of the one it is docked to. */
export const DOCKED: Placing = { at: [0, 2 * SCOUT_PORT_M], turned: 2 }
/** Two docked Scouts share the axes of the one whose ID comes first, for input and for drawing. Whether this is the other one. */
export const facesBack = (shipId: string, docked: string | undefined) => docked !== undefined && docked < shipId
const turn = ([x, y]: Point2, quarters = 0): Point2 => quarters === 1 ? [-y, x] : quarters === 2 ? [-x, -y] : quarters === 3 ? [y, -x] : [x, y]
/** A point in a Scout's own axes, seen from around it. */
export const outOf = ({ at, turned }: Placing, point: Point2): Point2 => plus(at, turn(point, turned))
/** A point around a Scout, in its own axes. */
export const into = ({ at, turned }: Placing, point: Point2): Point2 => turn(minus(point, at), turned && 4 - turned)

export interface WalkSurroundings {
  readonly scouts: readonly PlacedScout[]
  /** Other standing characters, in the same frame. */
  readonly people: readonly SurfaceObstacle[]
  /** What else is solid in the hall of the station, for someone in it or aboard a Scout docked with it. The hall is outside every Scout, like the ground. */
  readonly hall?: readonly SurfaceObstacle[]
  /** The Scout that the character is aboard. */
  readonly aboardId?: string
  /** How far a point is beyond the ground where people walk. Zero or less is allowed. */
  beyond(point: Point2): number
}

export const personObstacle = (id: string, [x, y]: Point2): SurfaceObstacle =>
  ({ id, x, y, halfWidth: WALK_RADIUS_M, halfHeight: WALK_RADIUS_M })

export const scoutSolids = (scout: PlacedScout): SurfaceObstacle[] =>
  [...SCOUT_FIXTURES, ...(scout.closed ? [SCOUT_ENTRY_DOOR] : []), ...(scout.locker ? [SCOUT_LOCKER] : [])].map(fixture => {
    const [x, y] = outOf(scout, [fixture.x, fixture.y])
    return { ...fixture, x, y, ...(scout.turned === 1 || scout.turned === 3) && { halfWidth: fixture.halfHeight, halfHeight: fixture.halfWidth } }
  })

export const touching = ([x, y]: Point2, obstacles: readonly SurfaceObstacle[]) =>
  samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M }, obstacles).collision

/** Move one character through its sweeps. The region owner and the browser's prediction share this step.
 * `crossed` is the Scout whose open aft door the character passed, in either direction. From a docked Scout that is the
 * Scout on the other side. */
export function stepWalk(start: Point2, sweeps: readonly Point2[], { scouts, people, hall, aboardId, beyond }: WalkSurroundings):
  { readonly point: Point2; readonly stopped: boolean; readonly crossed?: PlacedScout } {
  const nearby = scouts.filter(({ at }) => Math.hypot(...minus(at, start)) < scoutNearM)
  const obstacles = [...people, ...hall ?? [], ...nearby.flatMap(scoutSolids)]
  let point = start
  let stopped = false
  for (const motion of sweeps) {
    const length = Math.hypot(...motion)
    if (!length) continue
    const { moveFraction } = samplePhysicalSurface({ x: point[0], y: point[1], radiusM: WALK_RADIUS_M, motion }, obstacles)
    const fraction = moveFraction < 1 ? Math.max(0, moveFraction - CONTACT_GAP_M / length) : 1
    const target = plus(point, [motion[0] * fraction, motion[1] * fraction])
    stopped ||= fraction < 1
    if (beyond(target) <= 0 || beyond(target) < beyond(point)) point = target
    else stopped = true
  }
  if (point[0] === start[0] && point[1] === start[1]) return { point: start, stopped }
  const joined = hall ? undefined : scouts.find(({ turned }) => turned)
  const passed = nearby.find(scout => (aboardId === undefined || scout.shipId === aboardId) &&
    crossesScoutEntry(into(scout, start), into(scout, point), aboardId !== undefined, joined || hall ? SCOUT_ENTRY_HALF_DEPTH_M : 0))
  const crossed = passed && !passed.closed ? joined ?? passed : passed
  return crossed?.closed ? { point: start, stopped: true } : { point, stopped, ...(crossed && { crossed }) }
}
