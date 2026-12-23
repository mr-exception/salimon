import type { LifecycleFrame } from '../characters/run-persistence'
import { SCOUT_FIXTURES, SCOUT_POD_BERTH, SCOUT_POD_EXIT, type Point2 } from '../movement/scout-geometry'
import { samplePhysicalSurface, WALK_RADIUS_M, type SurfaceObstacle } from '../movement/surface-physics'
import { crossesScoutEntry, slidingSweeps, walkDisplacement } from '../movement/walking'
import { inWorld, type Avatar, type LandedShip, type OnlineState } from './region-state'

export interface WalkingGround {
  readonly regionId: string
  readonly planetId: string
  readonly radiusM: number
  /** Walking stops at this distance from the zone centre. */
  readonly limitM: number
  surfacePointM(tangent: Point2): LifecycleFrame['position']
}

// Farther than any point of a Scout's walls plus one step.
const scoutNearM = 10
// Planet-fixed positions round to about a nanometre. Contact keeps a wider gap so that
// rounding can never leave a character inside an obstacle, where a sweep would ignore it.
const contactGapM = 1e-6

const berthed = ({ kind, position: [x, , z] }: LifecycleFrame) =>
  kind === 'ship-local' && x === SCOUT_POD_BERTH[0] && z === SCOUT_POD_BERTH[1]
const minus = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]]
const plus = (a: Point2, b: Point2): Point2 => [a[0] + b[0], a[1] + b[1]]
const local = ({ position: [x, , z] }: LifecycleFrame): Point2 => [x, z]

/** Advance walking characters by one fixed step over the published flat starter ground.
 * A landed Scout's bow points to -Z, so ship-local and ground axes are parallel. */
export function openWalking(ground: WalkingGround) {
  const { regionId, planetId, radiusM, limitM } = ground
  const tangent = ({ position: [x, y, z] }: LifecycleFrame): Point2 => [x / y * radiusM, z / y * radiusM]
  const onGround = (point: Point2): LifecycleFrame =>
    ({ version: 1, kind: 'planet-fixed', regionId, supportId: planetId, position: ground.surfacePointM(point) })
  const aboard = (shipId: string, [x, z]: Point2): LifecycleFrame =>
    ({ version: 1, kind: 'ship-local', regionId, supportId: shipId, position: [x, 0, z] })

  function step(avatar: Avatar, direction: Point2, ships: readonly LandedShip[], others: readonly Avatar[]): LifecycleFrame {
    const { frame } = avatar
    const displacement = walkDisplacement(direction)
    const onShip = frame.kind === 'ship-local' ? ships.find(ship => ship.shipId === frame.supportId) : undefined
    if (!displacement[0] && !displacement[1] || !(onShip || frame.kind === 'planet-fixed')) return frame
    // Work in the character's own support frame. Only obstacles are converted.
    const origin: Point2 = onShip ? tangent(onShip.frame) : [0, 0]
    const inFrame = (other: LifecycleFrame): Point2 | undefined => {
      if (other.kind === 'planet-fixed') return minus(tangent(other), origin)
      if (other.supportId === onShip?.shipId) return local(other)
      const ship = ships.find(entry => entry.shipId === other.supportId)
      return ship && plus(minus(tangent(ship.frame), origin), local(other))
    }
    const people = others.flatMap(({ runId, frame }): SurfaceObstacle[] => {
      const at = berthed(frame) ? undefined : inFrame(frame)
      return at ? [{ id: runId, x: at[0], y: at[1], halfWidth: WALK_RADIUS_M, halfHeight: WALK_RADIUS_M }] : []
    })
    if (onShip && berthed(frame)) {
      const [x, y] = SCOUT_POD_EXIT
      return samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M }, people).collision ? frame : aboard(onShip.shipId, SCOUT_POD_EXIT)
    }
    const start = onShip ? local(frame) : tangent(frame)
    const nearby = ships.flatMap(ship => {
      const at = inFrame(ship.frame)!
      return Math.hypot(...minus(at, start)) < scoutNearM ? [{ shipId: ship.shipId, at }] : []
    })
    const obstacles = [...people, ...nearby.flatMap(({ at }) =>
      SCOUT_FIXTURES.map(fixture => ({ ...fixture, x: fixture.x + at[0], y: fixture.y + at[1] })))]
    let point = start
    for (const motion of slidingSweeps(displacement)) {
      const length = Math.hypot(...motion)
      if (!length) continue
      const { moveFraction } = samplePhysicalSurface({ x: point[0], y: point[1], radiusM: WALK_RADIUS_M, motion }, obstacles)
      const fraction = moveFraction < 1 ? Math.max(0, moveFraction - contactGapM / length) : 1
      const next = plus(point, [motion[0] * fraction, motion[1] * fraction])
      const distance = Math.hypot(...plus(origin, next))
      if (distance <= limitM || distance < Math.hypot(...plus(origin, point))) point = next
    }
    if (point[0] === start[0] && point[1] === start[1]) return frame
    if (onShip) return crossesScoutEntry(start, point, true) ? onGround(plus(origin, point)) : aboard(onShip.shipId, point)
    const boarded = nearby.find(({ at }) => crossesScoutEntry(minus(start, at), minus(point, at), false))
    return boarded ? aboard(boarded.shipId, minus(point, boarded.at)) : onGround(point)
  }

  /** Characters move in a stable order, and each one sees the moves before it. */
  return function walk(state: OnlineState, fence: number): OnlineState {
    const ships = Object.keys(state.ships).sort().map(id => state.ships[id]!)
    let { avatars } = state
    for (const runId of Object.keys(state.walks).sort()) {
      const avatar = avatars[runId]
      const { connectionId, direction } = state.walks[runId]!
      if (!inWorld(avatar, fence) || avatar.grace || avatar.connectionId !== connectionId) continue
      const others = Object.values(avatars).filter(other => other.runId !== runId && inWorld(other, fence))
      const frame = step(avatar, direction, ships, others)
      if (frame !== avatar.frame) avatars = { ...avatars, [runId]: { ...avatar, frame } }
    }
    return avatars === state.avatars ? state : { ...state, avatars }
  }
}
