import type { LifecycleFrame } from '../characters/run-persistence'
import type { Machine } from '../gameplay-network/protocol'
import { planRoute } from '../movement/routing'
import { SCOUT_CHAIR_EXITS, SCOUT_ENTRY_DOOR, SCOUT_ENTRY_REACH_M, SCOUT_FIXTURES, SCOUT_POD_BERTH, SCOUT_POD_EXITS,
  SCOUT_POINTS, type Point2 } from '../movement/scout-geometry'
import { samplePhysicalSurface, WALK_RADIUS_M, type SurfaceObstacle } from '../movement/surface-physics'
import { length, sub, type Vec3 } from '../world/vector'
import { crossesScoutEntry, occupiesScoutEntry, slidingSweeps, WALK_SPEED_MPS, WALK_STEP_S, walkDisplacement } from '../movement/walking'
import { abilities } from './vitals'
import { inWorld, type ActCommand, type Avatar, type LandedShip, type OnlineState, type Walk, type World } from './region-state'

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

const minus = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]]
const plus = (a: Point2, b: Point2): Point2 => [a[0] + b[0], a[1] + b[1]]
const local = ({ position: [x, , z] }: LifecycleFrame): Point2 => [x, z]
const stands = ({ kind, position: [x, , z] }: LifecycleFrame, point: Point2) => kind === 'ship-local' && x === point[0] && z === point[1]
const berthed = (frame: LifecycleFrame) => stands(frame, SCOUT_POD_BERTH)
const touching = ([x, y]: Point2, obstacles: readonly SurfaceObstacle[]) =>
  samplePhysicalSurface({ x, y, radiusM: WALK_RADIUS_M }, obstacles).collision

const solids = ({ door }: LandedShip, at: Point2): SurfaceObstacle[] =>
  [...SCOUT_FIXTURES, ...(door === 'closed' ? [SCOUT_ENTRY_DOOR] : [])]
    .map(fixture => ({ ...fixture, x: fixture.x + at[0], y: fixture.y + at[1] }))

export const posture = ({ frame, seated }: Pick<Avatar, 'frame' | 'seated'>): 'standing' | 'seated' | 'in-pod' =>
  seated ? 'seated' : berthed(frame) ? 'in-pod' : 'standing'

/** Advance walking characters by one fixed step over the published flat starter ground.
 * A landed Scout's bow points to -Z, so ship-local and ground axes are parallel. */
export function openWalking(ground: WalkingGround) {
  const { regionId, planetId, radiusM, limitM } = ground
  const tangent = ({ position: [x, y, z] }: LifecycleFrame): Point2 => [x / y * radiusM, z / y * radiusM]
  const onGround = (point: Point2): LifecycleFrame =>
    ({ version: 1, kind: 'planet-fixed', regionId, supportId: planetId, position: ground.surfacePointM(point) })
  const aboard = (shipId: string, [x, z]: Point2): LifecycleFrame =>
    ({ version: 1, kind: 'ship-local', regionId, supportId: shipId, position: [x, 0, z] })

  /** Where a frame is on the ground around the zone centre. */
  function groundPoint({ ships }: World, frame: LifecycleFrame): Point2 | undefined {
    if (frame.kind === 'planet-fixed') return tangent(frame)
    const ship = frame.kind === 'ship-local' ? ships[frame.supportId] : undefined
    // Aboard a ship in flight, nobody is on this ground.
    return ship && !ship.flight ? plus(tangent(ship.frame), local(frame)) : undefined
  }

  const surfaceOf = (point: Point2) => ground.surfacePointM(point) as Vec3
  /** Where a frame is around the planet's centre. */
  function place(world: World, frame: LifecycleFrame): Vec3 | undefined {
    const flight = frame.kind === 'ship-local' ? world.ships[frame.supportId]?.flight : undefined
    if (flight) return flight.motion.positionM
    const point = groundPoint(world, frame)
    return point && surfaceOf(point)
  }

  /** Everything around one character, in that character's own support frame. */
  function surroundings({ avatars, ships }: World, { runId, frame, fence }: Avatar) {
    const onShip = frame.kind === 'ship-local' ? ships[frame.supportId] : undefined
    if (!onShip && frame.kind !== 'planet-fixed') return null
    const origin: Point2 = onShip ? tangent(onShip.frame) : [0, 0]
    const inFrame = (other: LifecycleFrame): Point2 | undefined => {
      if (onShip && other.kind === 'ship-local' && other.supportId === onShip.shipId) return local(other)
      const point = groundPoint({ avatars, ships }, other)
      return point && minus(point, origin)
    }
    // A character in a pod or chair is within that fixture's own footprint.
    const people = Object.values(avatars).flatMap((other): SurfaceObstacle[] => {
      const at = other.runId === runId || !inWorld(other, fence) || posture(other) !== 'standing' ||
        onShip?.flight && other.frame.supportId !== onShip.shipId ? undefined : inFrame(other.frame)
      return at ? [{ id: other.runId, x: at[0], y: at[1], halfWidth: WALK_RADIUS_M, halfHeight: WALK_RADIUS_M }] : []
    })
    return { onShip, origin, inFrame, people, start: onShip ? local(frame) : tangent(frame) }
  }

  /** The character's frame out of its chair, unless every spot beside it is taken. */
  function rise(world: World, avatar: Avatar): LifecycleFrame | null {
    const around = surroundings(world, avatar)
    const exit = around && SCOUT_CHAIR_EXITS.find(point => !touching(point, around.people))
    return around?.onShip && exit ? aboard(around.onShip.shipId, exit) : null
  }

  function stepAvatar(world: World, avatar: Avatar, walk: Walk, mayPlan: () => boolean): { frame: LifecycleFrame; walk: Walk } {
    const { frame } = avatar
    const idle = { frame, walk }
    const following = walk.route === 'planning' || walk.route === 'moving'
    const end = (route: 'arrived' | 'failed', frame = avatar.frame) => {
      const { connectionId, sequence } = walk
      return { frame, walk: { connectionId, sequence, route } }
    }
    if (!following && !walk.direction?.some(Boolean)) return idle
    const around = surroundings(world, avatar)
    if (!around || avatar.seated) return following ? end('failed') : idle
    const { onShip, origin, inFrame, people, start } = around
    const { movement } = abilities(avatar)
    const stepM = WALK_SPEED_MPS * WALK_STEP_S * movement
    if (onShip && berthed(frame)) {
      const exit = SCOUT_POD_EXITS.find(point => !touching(point, people))
      if (exit) return { frame: aboard(onShip.shipId, exit), walk }
      return following ? end('failed') : idle
    }
    // A ship in flight has only itself around. Its site stays closed on the ground, as if it still stood there.
    const ships = Object.keys(world.ships).sort().map(id => world.ships[id]!).filter(ship => !onShip?.flight || ship === onShip)
    const permitted = (point: Point2) => Boolean(onShip?.flight) || Math.hypot(...plus(origin, point)) <= limitM

    let next = walk
    let sweeps: readonly Point2[]
    if (walk.route === 'planning') {
      if (!mayPlan()) return idle
      const { shipId, point } = walk.destination!
      const support = shipId === null ? undefined : world.ships[shipId]
      const base = shipId === null ? minus([0, 0], origin) : support && inFrame(support.frame)
      const waypoints = base && planRoute(start, plus(base, point), ships.flatMap(ship => solids(ship, inFrame(ship.frame)!)), permitted)
      if (!waypoints) return end('failed')
      // Waypoints stay valid across the aft opening because they use ground axes from the zone centre.
      next = { ...walk, route: 'moving', waypoints: waypoints.map(waypoint => plus(origin, waypoint)) }
    }
    if (following) {
      const waypoints = next.waypoints!.map(waypoint => minus(waypoint, origin))
      while (waypoints.length && Math.hypot(...minus(waypoints[0]!, start)) < contactGapM) waypoints.shift()
      if (!waypoints.length) return end('arrived')
      next = { ...next, waypoints: waypoints.map(waypoint => plus(origin, waypoint)) }
      // A routed step sweeps the planned edge itself. Sliding could clip a corner that the edge clears.
      const remaining = minus(waypoints[0]!, start)
      sweeps = [Math.hypot(...remaining) < stepM ? remaining : walkDisplacement([remaining[0] / stepM, remaining[1] / stepM], movement)]
    } else sweeps = slidingSweeps(walkDisplacement(walk.direction!, movement))

    const nearby = ships.flatMap(ship => {
      const at = inFrame(ship.frame)!
      return Math.hypot(...minus(at, start)) < scoutNearM ? [{ ship, at }] : []
    })
    const obstacles = [...people, ...nearby.flatMap(({ ship, at }) => solids(ship, at))]
    let point = start
    let stopped = false
    for (const motion of sweeps) {
      const length = Math.hypot(...motion)
      if (!length) continue
      const { moveFraction } = samplePhysicalSurface({ x: point[0], y: point[1], radiusM: WALK_RADIUS_M, motion }, obstacles)
      const fraction = moveFraction < 1 ? Math.max(0, moveFraction - contactGapM / length) : 1
      const target = plus(point, [motion[0] * fraction, motion[1] * fraction])
      stopped ||= fraction < 1
      if (permitted(target) || Math.hypot(...plus(origin, target)) < Math.hypot(...plus(origin, point))) point = target
      else stopped = true
    }
    let moved = frame
    if (point[0] !== start[0] || point[1] !== start[1]) {
      const crossed = nearby.find(({ ship, at }) => (!onShip || ship === onShip) &&
        crossesScoutEntry(minus(start, at), minus(point, at), Boolean(onShip)))
      if (crossed?.ship.door === 'closed') stopped = true
      else if (onShip) moved = crossed ? onGround(plus(origin, point)) : aboard(onShip.shipId, point)
      else moved = crossed ? aboard(crossed.ship.shipId, minus(point, crossed.at)) : onGround(point)
    }
    return following && stopped ? end('failed', moved) : { frame: moved, walk: next }
  }

  return {
    rise,

    /** Characters and landed Scouts within a distance of one character, inside or outside any hull.
     * A Scout carrying a listed character is always listed, so every ship frame can be resolved. */
    nearby<Fixed extends { readonly frame: LifecycleFrame }>(world: World, fence: number, viewer: Avatar, distanceM: number,
      fixed: readonly Fixed[] = []) {
      const centre = place(world, viewer.frame)
      const near = (at: Vec3 | undefined) => centre !== undefined && at !== undefined && length(sub(at, centre)) <= distanceM
      const avatars = Object.values(world.avatars).filter(avatar =>
        inWorld(avatar, fence) && (avatar.runId === viewer.runId || near(place(world, avatar.frame))))
      const carriers = new Set(avatars.map(({ frame }) => frame.kind === 'ship-local' ? frame.supportId : undefined))
      return { avatars, fixed: fixed.filter(({ frame }) => near(place(world, frame))), ships: Object.values(world.ships).filter(ship => carriers.has(ship.shipId) || near(ship.flight?.motion.positionM ?? place(world, ship.frame))) }
    },

    /** Characters move in a stable order, and each one sees the moves before it. */
    walk(state: OnlineState, fence: number, tick = '0'): OnlineState {
      let { avatars, walks } = state
      const runIds = Object.keys(walks).sort()
      // Planning is bounded to one route per tick. The first candidate rotates so that no one waits forever.
      const planning = runIds.filter(runId => walks[runId]!.route === 'planning')
      const planner = planning[Number(BigInt(tick) % BigInt(planning.length || 1))]
      for (const runId of runIds) {
        const avatar = avatars[runId]
        const walk = walks[runId]!
        if (!inWorld(avatar, fence) || avatar.grace || avatar.connectionId !== walk.connectionId) continue
        const next = stepAvatar({ avatars, ships: state.ships }, avatar, walk, () => runId === planner)
        if (next.frame !== avatar.frame) avatars = { ...avatars, [runId]: { ...avatar, frame: next.frame } }
        if (next.walk !== walk) walks = { ...walks, [runId]: next.walk }
      }
      return avatars === state.avatars && walks === state.walks ? state : { ...state, avatars, walks }
    },

    /** Whether the character can use a fixture of the ship it is aboard. */
    reaches({ frame }: Avatar, shipId: string, fixture: 'pod' | 'cockpit' | 'storage' | 'core' | Machine) {
      if (frame.kind !== 'ship-local' || frame.supportId !== shipId) return false
      const points: readonly (readonly [Point2, number])[] = fixture === 'pod' ? [[SCOUT_POD_BERTH, 1.9]]
        : fixture === 'cockpit' ? [[SCOUT_POINTS.cockpit, 1.9], [SCOUT_POINTS.chair, 1]]
        : [[SCOUT_POINTS[fixture], 1.9]]
      return points.some(([point, reachM]) => Math.hypot(...minus(point, local(frame))) <= reachM + 1e-9)
    },
    seat: (shipId: string) => aboard(shipId, SCOUT_POINTS.chair),

    /** Settle one physical action at its tick. Null refuses it and changes nothing. */
    act(state: OnlineState, fence: number, { connectionId, action, targetId }: ActCommand): OnlineState | null {
      const avatar = Object.values(state.avatars).find(entry =>
        inWorld(entry, fence) && !entry.grace && entry.connectionId === connectionId)
      const around = avatar && surroundings(state, avatar)
      if (!around) return null
      if (action === 'stand') {
        if (!avatar.seated || avatar.frame.supportId + ':cockpit' !== targetId) return null
        const frame = rise(state, avatar)
        const { seated, ...rest } = avatar
        return frame && { ...state, avatars: { ...state.avatars, [avatar.runId]: { ...rest, frame } } }
      }
      const ship = Object.values(state.ships).find(entry => entry.shipId + ':entry' === targetId)
      if (!ship || ship.flight || posture(avatar) !== 'standing') return null
      const at = around.inFrame(ship.frame)!
      const position = minus(around.start, at)
      if (Math.hypot(...minus(position, SCOUT_POINTS.entry)) > SCOUT_ENTRY_REACH_M + 1e-9) return null
      const { door, ...rest } = ship
      const opened = action === 'open'
      if (opened === (door !== 'closed')) return state
      if (!opened && [around.start, ...around.people.map(({ x, y }): Point2 => [x, y])]
        .some(point => occupiesScoutEntry(minus(point, at)))) return null
      return { ...state, ships: { ...state.ships, [ship.shipId]: opened ? rest : { ...rest, door: 'closed' } } }
    },
  }
}
