import type { LifecycleFrame } from '../characters/run-persistence'
import { beyondHall, hallSolids, mooringAt } from '../movement/hall'
import { approachParts, type ApproachPart, type Machine } from '../gameplay-network/protocol'
import { planApproach, planRoute, type Approach } from '../movement/routing'
import { SCOUT_CHAIR_EXITS, SCOUT_ENTRY_REACH_M, SCOUT_LOCKER, SCOUT_POD_BERTH, SCOUT_POD_EXITS, SCOUT_POINTS, type Point2 } from '../movement/scout-geometry'
import { CONTACT_GAP_M, DOCKED, facesBack, into, minus, outOf, personObstacle, plus, scoutSolids, stepWalk, touching, type PlacedScout, type Placing } from '../movement/step'
import type { SurfaceObstacle } from '../movement/surface-physics'
import { lockerBuilt } from '../ship/utility-locker'
import type { Ground, GroundChart } from '../world/ground'
import type { Station } from '../world/station'
import { length, sub, type Vec3 } from '../world/vector'
import { occupiesScoutEntry, slidingSweeps, WALK_SPEED_MPS, WALK_STEP_S, walkDisplacement } from '../movement/walking'
import { abilities } from './vitals'
import { hullById, inBerth, inWorld, type ActCommand, type Avatar, type LandedShip, type Machines, type OnlineState, type Walk, type World } from './region-state'

type Everything = World & { readonly machines: Machines; readonly loot: OnlineState['loot'] }

export interface WalkingGround {
  readonly regionId: string
  readonly planetId: string
  readonly station: Station | null
  /** The axes in which people walk, anywhere on the planet. */
  readonly ground: Ground
  /** The point of the ground in a direction from the planet's centre. */
  groundM(direction: Vec3): Vec3
}

const local = ({ position: [x, , z] }: LifecycleFrame): Point2 => [x, z]
const stands = ({ kind, position: [x, , z] }: LifecycleFrame, point: Point2) => kind === 'ship-local' && x === point[0] && z === point[1]
/** The axes that a planned walk uses in the station and aboard the Scouts docked with it: those of its deck. */
const DECK = 'deck'
/** How far from the middle of a door someone stands to use it. Neither its own door nor that of a docked ship closes on anyone there. */
const doorStandM = [-.9, 1.2] as const
/** How near someone walks to an outcrop, to dropped belongings or to another character, which are all usable from 1.9 m. */
const thingStandM = 1.2, thingReachM = 1.8
/** Whether a point in a Scout's own axes is inside its hull. */
const inHull = ([x, y]: Point2) => Math.abs(x) < 2.65 && y > -6.1 && y < SCOUT_POINTS.entry[1]
/** From where each fixture is used, as places in a Scout's own axes with their reach. */
const fixtureReach = (fixture: Exclude<ApproachPart, 'entry'>): readonly (readonly [Point2, number])[] => fixture === 'pod' ? [[SCOUT_POD_BERTH, 1.9]]
  : fixture === 'locker' ? [[[SCOUT_LOCKER.x, SCOUT_LOCKER.y], SCOUT_LOCKER.reachM]]
  : fixture === 'cockpit' ? [[SCOUT_POINTS.chair, 1], [SCOUT_POINTS.cockpit, 1.9]]
  : [[SCOUT_POINTS[fixture], 1.9]]
/** The frame of a ship that stands on another site. */
export const siteFrame = (frame: LifecycleFrame, position: Vec3): LifecycleFrame => ({ ...frame, position })
export const posture = ({ frame, seated }: Pick<Avatar, 'frame' | 'seated'>): 'standing' | 'seated' | 'in-pod' =>
  seated ? 'seated' : inBerth(frame) ? 'in-pod' : 'standing'

/** The hull that a frame lies in. */
export const hullOf = (world: Pick<World, 'ships' | 'wrecks'>, { kind, supportId }: Pick<LifecycleFrame, 'kind' | 'supportId'>) =>
  kind === 'ship-local' || kind === 'wreck-local' ? hullById(world, supportId) : undefined

/** Advance walking characters by one fixed step over the published ground.
 * Ship-local axes are parallel to the ground chart around a landed Scout. */
export function openWalking({ regionId, planetId, station, ground, groundM }: WalkingGround) {
  const surfaceOf = (chart: GroundChart, point: Point2) => groundM(ground.directionOf(chart, point))
  const onGround = (chart: GroundChart, point: Point2): LifecycleFrame =>
    ({ version: 1, kind: 'planet-fixed', regionId, supportId: planetId, position: surfaceOf(chart, point) })
  const aboard = (supportId: string, [x, z]: Point2, kind: 'ship-local' | 'wreck-local' | 'station-local' = 'ship-local'): LifecycleFrame =>
    ({ version: 1, kind, regionId, supportId, position: [x, 0, z] })
  const inHall = ({ kind, supportId }: LifecycleFrame) => kind === 'station-local' && supportId === station?.id
  /** Where a Scout docked with the station is on the deck. */
  const mooring = (ship: LandedShip | undefined) => ship?.flight?.moored && mooringAt(station!, ship.flight.moored.port)

  /** Where a frame is on a chart, unless it is too far away for that chart. */
  function groundPoint(world: World, frame: LifecycleFrame, chart: GroundChart): Point2 | undefined {
    // The hull of a wreck in orbit has its axes from where it came into view.
    if (frame.kind === 'planet-fixed' || frame.kind === 'open-space') return ground.pointOn(chart, frame.position)
    const hull = hullOf(world, frame)
    // Aboard a ship in flight, nobody is on this ground.
    const at = hull && !hull.flight ? ground.pointOn(chart, hull.frame.position) : undefined
    return at && plus(at, local(frame))
  }

  /** Where a frame is around the planet's centre. */
  function place(world: World, frame: LifecycleFrame): Vec3 | undefined {
    if (frame.kind === 'planet-fixed') return frame.position
    if (inHall(frame)) return world.stationM
    const hull = hullOf(world, frame)
    if (!hull) return
    if (hull.flight) return hull.flight.motion.positionM
    const chart = ground.chartAt(hull.frame.position)
    return surfaceOf(chart, groundPoint(world, frame, chart)!)
  }

  /** Everything around one character, in that character's own support frame. A planned walk keeps the chart it started on. */
  function surroundings(world: World, { runId, frame, fence }: Avatar, planned?: string) {
    const onShip = hullOf(world, frame), here = mooring(onShip)
    if (here || inHall(frame)) return onDeck(world, { runId, frame, fence }, onShip, here)
    return outsideStation(world, { runId, frame, fence }, onShip, planned)
  }

  /** Everything around someone in the station or aboard a Scout docked with it, in the axes of the deck. */
  function onDeck(world: World, { runId, frame, fence }: Pick<Avatar, 'runId' | 'frame' | 'fence'>, onShip: LandedShip | undefined, placing: Placing | undefined) {
    const inFrame = (other: LifecycleFrame): Point2 | undefined => {
      const at = other.kind === 'ship-local' ? mooring(hullOf(world, other)) : undefined
      return inHall(other) ? local(other) : at && outOf(at, local(other))
    }
    const moored = Object.keys(world.ships).sort().map(id => world.ships[id]!).filter(ship => ship.flight?.moored)
    const people = Object.values(world.avatars).flatMap((other): SurfaceObstacle[] => {
      const at = other.runId === runId || !inWorld(other, fence) || posture(other) !== 'standing' ? undefined : inFrame(other.frame)
      return at ? [personObstacle(other.runId, at)] : []
    })
    return { onShip, docked: undefined, deck: { moored, ports: moored.map(({ flight }) => flight!.moored!.port) }, chart: ground.chartOf('')!, origin: [0, 0] as const, inFrame, people,
      /** From the axes of the ship that they are aboard. */
      out: (point: Point2) => placing ? outOf(placing, point) : point, start: inFrame(frame)! }
  }

  function outsideStation(world: World, { runId, frame, fence }: Pick<Avatar, 'runId' | 'frame' | 'fence'>, onShip: LandedShip | undefined, planned?: string) {
    if (!onShip && frame.kind !== 'planet-fixed') return null
    const at = (onShip?.frame ?? frame).position
    const chart = (planned === undefined ? undefined : ground.chartOf(planned)) ?? ground.chartAt(at)
    const here = ground.pointOn(chart, at)
    if (!here) return null
    const origin: Point2 = onShip ? here : [0, 0]
    const docked = onShip?.flight?.docked === undefined ? undefined : hullById(world, onShip.flight.docked)
    const inFrame = (other: LifecycleFrame): Point2 | undefined => {
      if (onShip && other.kind === frame.kind && other.supportId === onShip.shipId) return local(other)
      if (docked && ['ship-local', 'wreck-local'].includes(other.kind) && other.supportId === docked.shipId) return outOf(DOCKED, local(other))
      const point = groundPoint(world, other, chart)
      return point && minus(point, origin)
    }
    // A character in a pod or chair is within that fixture's own footprint.
    const people = Object.values(world.avatars).flatMap((other): SurfaceObstacle[] => {
      const at = other.runId === runId || !inWorld(other, fence) || posture(other) !== 'standing' ||
        onShip?.flight && other.frame.supportId !== onShip.shipId && other.frame.supportId !== docked?.shipId ? undefined : inFrame(other.frame)
      return at ? [personObstacle(other.runId, at)] : []
    })
    return { onShip, docked, deck: undefined, chart, origin, inFrame, people, out: (point: Point2) => point, start: onShip ? local(frame) : here }
  }

  /** The character's frame out of its chair, unless every spot beside it is taken. */
  function rise(world: World, avatar: Avatar): LifecycleFrame | null {
    const around = surroundings(world, avatar)
    const exit = around && SCOUT_CHAIR_EXITS.find(point => !touching(around.out(point), around.people))
    return around?.onShip && exit ? aboard(around.onShip.shipId, exit) : null
  }

  /** Where to stand for using a thing, in the axes of a character's surroundings. Whether it may be used is decided when that is asked. */
  function approachTo(world: Everything, avatar: Avatar, targetId: string, around: NonNullable<ReturnType<typeof surroundings>>, scouts: readonly PlacedScout[],
    outcropAt: (id: string) => LifecycleFrame | undefined): Approach | undefined {
    const { onShip, docked, deck, inFrame, people, start } = around
    const free = (place: Point2) => !touching(place, people)
    const other = Object.hasOwn(world.avatars, targetId) && targetId !== avatar.runId ? world.avatars[targetId] : undefined
    const frame = outcropAt(targetId) ?? (Object.hasOwn(world.loot, targetId) ? world.loot[targetId]!.frame : undefined) ??
      (other && inWorld(other, avatar.fence) && posture(other) === 'standing' ? other.frame : undefined)
    if (frame) {
      const centre = inFrame(frame)
      if (!centre) return
      const hull = frame.kind === 'ship-local' || frame.kind === 'wreck-local' ? frame.supportId : undefined
      const away = (place: Point2) => Math.hypot(...minus(place, start))
      return {
        places: [thingStandM, thingStandM / 2].flatMap(radiusM => Array.from({ length: 16 }, (_, index): Point2 =>
          plus(centre, [radiusM * Math.cos(index * Math.PI / 8), radiusM * Math.sin(index * Math.PI / 8)])).sort((a, b) => away(a) - away(b))),
        // It is handed over on one floor only: not through a wall, nor over a threshold.
        accepted: place => Math.hypot(...minus(place, centre)) <= thingReachM && free(place) && scouts.find(scout => inHull(into(scout, place)))?.shipId === hull,
      }
    }
    const [, shipId = '', part] = /^(.*):([a-z]+)$/.exec(targetId) ?? []
    const ship = Object.hasOwn(world.ships, shipId) ? world.ships[shipId] : undefined
    const scout = ship && scouts.find(entry => entry.shipId === shipId)
    if (!scout || !approachParts.includes(part as ApproachPart)) return
    const spot = (x: number, y: number) => outOf(scout, [x, y])
    if (part === 'entry') {
      const [x, y] = SCOUT_POINTS.entry
      // In flight a door only leads into another ship or the station.
      if (ship.flight && !deck && !(docked && (ship === docked || ship === onShip))) return
      // Nobody walks through the door just to use it from the other side.
      const sides = inHull(into(scout, start)) ? doorStandM : [...doorStandM].reverse()
      const places = sides.flatMap(beyondM => [0, -.4, .4].map(aside => spot(x + aside, y + beyondM)))
      return { places, accepted: place => {
        const at = into(scout, place)
        return Math.hypot(...minus(at, SCOUT_POINTS.entry)) <= SCOUT_ENTRY_REACH_M && !occupiesScoutEntry(at) && free(place) &&
          (at[1] > y || Math.abs(at[0]) < 2.5)
      } }
    }
    const fixture = part as Exclude<ApproachPart, 'entry'>, reach = fixtureReach(fixture)
    if (fixture === 'locker' && !world.machines[shipId]?.machines.locker) return
    return { places: [], beside: outOf(scout, reach[0]![0]), accepted: place => {
      const at = into(scout, place)
      return inHull(at) && free(place) && reach.some(([point, reachM]) => Math.hypot(...minus(point, at)) <= reachM)
    } }
  }

  function stepAvatar(world: Everything, avatar: Avatar, walk: Walk, mayPlan: () => boolean, outcropAt: (id: string) => LifecycleFrame | undefined): { frame: LifecycleFrame; walk: Walk } {
    const { frame } = avatar
    const idle = { frame, walk }
    const following = walk.route === 'planning' || walk.route === 'moving'
    const end = (route: 'arrived' | 'failed', frame = avatar.frame) => {
      const { connectionId, sequence } = walk
      return { frame, walk: { connectionId, sequence, route } }
    }
    if (!following && !walk.direction?.some(Boolean)) return idle
    const around = surroundings(world, avatar, following ? walk.chart : undefined)
    // A way that was planned before the ship docked or left leads nowhere now.
    if (!around || avatar.seated || walk.route === 'moving' && (walk.chart === DECK) !== !!around.deck) return following ? end('failed') : idle
    const { onShip, docked, deck, chart, origin, inFrame, people, out, start } = around
    const { movement } = abilities(avatar)
    const stepM = WALK_SPEED_MPS * WALK_STEP_S * movement
    if (onShip && inBerth(frame)) {
      const exit = SCOUT_POD_EXITS.find(point => !touching(out(point), people))
      if (exit) return { frame: aboard(onShip.shipId, exit), walk }
      return following ? end('failed') : idle
    }
    // A ship in flight has only itself and the one it is docked to around. Its site stays closed on the ground, as if it still stood there.
    const scouts = deck ? deck.moored.map((ship): PlacedScout => ({ shipId: ship.shipId, ...mooring(ship)!, closed: ship.door === 'closed',
      locker: lockerBuilt(world.machines[ship.shipId]?.machines.locker) })) : (onShip?.flight ? [onShip] : Object.keys(world.ships).sort().map(id => world.ships[id]!))
      .flatMap(({ shipId, frame, door, flight }) => [{ frame, closed: door === 'closed', locker: lockerBuilt(world.machines[shipId]?.machines.locker) },
        // The site that a ship is landing on is taken too.
        ...(flight?.site && !onShip?.flight ? [{ frame: siteFrame(frame, flight.site), closed: true }] : [])]
        .flatMap(({ frame, ...solid }): PlacedScout[] => {
          const at = inFrame(frame)
          return at ? [{ shipId, at, ...solid }] : []
        }))
    if (docked) scouts.push({ shipId: docked.shipId, ...DOCKED, closed: docked.door === 'closed',
      locker: lockerBuilt(world.machines[docked.shipId]?.machines.locker) })
    if (!deck && !onShip?.flight) for (const { wreckId, frame, flight } of Object.values(world.wrecks)) {
      const at = flight ? undefined : inFrame(frame)
      if (at) scouts.push({ shipId: wreckId, at, closed: false })
    }
    const beyondGround = ground.beyondWalking(chart, plus(origin, start))
    const hall = deck && hallSolids(station!, deck.ports)
    const beyond = onShip?.flight ? () => 0 : deck ? beyondHall(station!, deck.ports) : (point: Point2) => beyondGround(plus(origin, point))

    let next = walk
    let sweeps: readonly Point2[]
    if (walk.route === 'planning') {
      if (!mayPlan()) return idle
      const solids = [...hall ?? [], ...scouts.flatMap(scoutSolids)], permitted = (point: Point2) => beyond(point) <= 0
      const planTo = ({ shipId, chart: id = '', point }: NonNullable<Walk['destination']>) => {
        const support = shipId === null ? undefined : hullById(world, shipId), base = support && support.shipId !== docked?.shipId ? inFrame(support.frame) : undefined
        const chosen = shipId === null ? ground.chartOf(id) : undefined, spot = chosen && ground.pointOn(chart, ground.directionOf(chosen, point))
        const goal = deck ? shipId === station!.id ? point : support && mooring(support) && outOf(mooring(support)!, point) : spot ? minus(spot, origin) : support && support.shipId === docked?.shipId ? outOf(DOCKED, point) : base && plus(base, point)
        return goal && planRoute(start, goal, solids, permitted)
      }
      const approach = walk.approach === undefined ? undefined : approachTo(world, avatar, walk.approach, around, scouts, outcropAt)
      const waypoints = walk.destination ? planTo(walk.destination) : approach && planApproach(start, approach, solids, permitted)
      if (!waypoints) return end('failed')
      // Waypoints stay valid across the aft opening because they use the axes of the ground.
      next = { ...walk, route: 'moving', chart: deck ? DECK : chart.id, waypoints: waypoints.map(waypoint => plus(origin, waypoint)) }
    }
    if (following) {
      const waypoints = next.waypoints!.map(waypoint => minus(waypoint, origin))
      while (waypoints.length && Math.hypot(...minus(waypoints[0]!, start)) < CONTACT_GAP_M) waypoints.shift()
      if (!waypoints.length) return end('arrived')
      next = { ...next, waypoints: waypoints.map(waypoint => plus(origin, waypoint)) }
      // A routed step sweeps the planned edge itself. Sliding could clip a corner that the edge clears.
      const remaining = minus(waypoints[0]!, start)
      sweeps = [Math.hypot(...remaining) < stepM ? remaining : walkDisplacement([remaining[0] / stepM, remaining[1] / stepM], movement)]
    } else {
      const [x, y] = walk.direction!
      sweeps = slidingSweeps(walkDisplacement(onShip && facesBack(onShip.shipId, docked?.shipId) ? [-x, -y] : [x, y], movement))
    }

    const { point, stopped, crossed } = stepWalk(start, sweeps, { scouts, people, beyond, ...(hall && { hall }), ...(onShip && { aboardId: onShip.shipId }) })
    let moved = frame
    if (point !== start) {
      const inside = (id: string, point: Point2) => aboard(id, point, Object.hasOwn(world.wrecks, id) ? 'wreck-local' : 'ship-local')
      if (deck) {
        const own = onShip && !crossed ? onShip : undefined
        moved = own ? inside(own.shipId, into(mooring(own)!, point)) : crossed && !onShip ? inside(crossed.shipId, into(crossed, point)) : aboard(station!.id, point, 'station-local')
      } else if (docked && crossed) {
        moved = inside(docked.shipId, into(DOCKED, point))
        // The rest of a planned way goes on in the axes of the other ship.
        const there = ground.chartAt(docked.frame.position), base = ground.pointOn(there, docked.frame.position)!
        if (next.waypoints) next = { ...next, chart: there.id, waypoints: next.waypoints.map(waypoint => plus(base, into(DOCKED, minus(waypoint, origin)))) }
      } else if (onShip) moved = crossed ? onGround(chart, plus(origin, point)) : inside(onShip.shipId, point)
      else moved = crossed ? inside(crossed.shipId, minus(point, crossed.at)) : onGround(chart, point)
    }
    return following && stopped ? end('failed', moved) : { frame: moved, walk: next }
  }

  return {
    rise,

    /** What is left of a planned walk, in the axes of the ship, wreck or station around the character, or of the ground. */
    way(world: World, { frame }: Avatar, { route, waypoints, chart }: Walk): { readonly frame: Pick<LifecycleFrame, 'kind' | 'regionId' | 'supportId'>; readonly chart?: string; readonly points: readonly Point2[] } | undefined {
      if (route !== 'moving' || !waypoints?.length || chart === undefined) return
      const hull = hullOf(world, frame)
      // A ship that docked or left meanwhile ends the walk at the next step.
      if ((chart === DECK) !== !!(mooring(hull) || inHall(frame))) return
      if (chart === DECK) return { frame: aboard(station!.id, [0, 0], 'station-local'), points: waypoints }
      const axes = ground.chartOf(chart)
      if (!axes) return
      if (!hull?.flight) return { frame: { kind: 'planet-fixed', regionId, supportId: planetId }, chart, points: waypoints }
      // Aboard a ship in flight the way was planned around the site that it left.
      const origin = ground.pointOn(axes, hull.frame.position)
      return origin && { frame, points: waypoints.map(point => minus(point, origin)) }
    },

    /** Characters, Scouts and wrecks within a distance of one character, inside or outside any hull.
     * Whatever holds a listed character or thing is always listed, so every frame can be resolved. */
    nearby<Fixed extends { readonly frame: LifecycleFrame }>(world: World, fence: number, viewer: Avatar, distanceM: number,
      fixed: readonly Fixed[] = []) {
      const centre = place(world, viewer.frame)
      const near = (at: Vec3 | undefined) => centre !== undefined && at !== undefined && length(sub(at, centre)) <= distanceM
      const avatars = Object.values(world.avatars).filter(avatar =>
        inWorld(avatar, fence) && (avatar.runId === viewer.runId || near(place(world, avatar.frame))))
      const things = fixed.filter(({ frame }) => near(place(world, frame)))
      const carriers = new Set([...avatars, ...things].map(({ frame }) => frame.supportId))
      return { avatars, fixed: things,
        ships: Object.values(world.ships).filter(ship => carriers.has(ship.shipId) || near(ship.flight?.motion.positionM ?? place(world, ship.frame))),
        wrecks: Object.values(world.wrecks).filter(({ wreckId, frame, flight }) => carriers.has(wreckId) || near(flight?.motion.positionM ?? frame.position)) }
    },

    /** Whether anyone in the world is within a distance of a place. */
    watched(world: World, fence: number, frame: LifecycleFrame, distanceM: number) {
      const centre = place(world, frame)
      return centre !== undefined && Object.values(world.avatars).some(avatar => {
        const at = inWorld(avatar, fence) ? place(world, avatar.frame) : undefined
        return at !== undefined && length(sub(at, centre)) <= distanceM
      })
    },

    /** The same place on the ground, for someone whose wreck is gone. */
    outdoors(world: World, frame: LifecycleFrame): LifecycleFrame {
      return { version: 1, kind: 'planet-fixed', regionId, supportId: planetId, position: place(world, frame)! }
    },

    /** The nearest of many things that do not move, up to a number. */
    nearest<Fixed extends { readonly frame: LifecycleFrame }>(world: World, viewer: Avatar, distanceM: number, fixed: readonly Fixed[], most: number) {
      const centre = place(world, viewer.frame)
      if (!centre) return []
      return fixed.flatMap(thing => {
        const at = place(world, thing.frame), away = at ? length(sub(at, centre)) : Infinity
        return away <= distanceM ? [{ thing, away }] : []
      }).sort((a, b) => a.away - b.away).slice(0, most).map(({ thing }) => thing)
    },

    /** Characters move in a stable order, and each one sees the moves before it. */
    walk(state: OnlineState, fence: number, tick = '0', outcropAt: (id: string) => LifecycleFrame | undefined = () => undefined): OnlineState {
      let { avatars, walks } = state
      const runIds = Object.keys(walks).sort()
      // Planning is bounded to one route per tick. The first candidate rotates so that no one waits forever.
      const planning = runIds.filter(runId => walks[runId]!.route === 'planning')
      const planner = planning[Number(BigInt(tick) % BigInt(planning.length || 1))]
      for (const runId of runIds) {
        const avatar = avatars[runId]
        const walk = walks[runId]!
        if (!inWorld(avatar, fence) || avatar.grace || avatar.connectionId !== walk.connectionId) continue
        const next = stepAvatar({ avatars, ships: state.ships, wrecks: state.wrecks, machines: state.machines, loot: state.loot, ...(state.stationM && { stationM: state.stationM }) }, avatar, walk, () => runId === planner, outcropAt)
        if (next.frame !== avatar.frame) avatars = { ...avatars, [runId]: { ...avatar, frame: next.frame } }
        if (next.walk !== walk) walks = { ...walks, [runId]: next.walk }
      }
      return avatars === state.avatars && walks === state.walks ? state : { ...state, avatars, walks }
    },

    /** Whether the character can use a fixture of the ship it is aboard. */
    reaches({ frame }: Avatar, shipId: string, fixture: 'pod' | 'cockpit' | 'storage' | 'core' | 'locker' | Machine) {
      if (frame.kind !== 'ship-local' || frame.supportId !== shipId) return false
      return fixtureReach(fixture).some(([point, reachM]) => Math.hypot(...minus(point, local(frame))) <= reachM + 1e-9)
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
      if (action === 'allow-docking' || action === 'refuse-docking') {
        const own = avatar.ownedShipId === undefined ? undefined : state.ships[avatar.ownedShipId]
        if (!own || !avatar.seated || own.shipId + ':cockpit' !== targetId) return null
        const { docking, ...ship } = own
        return { ...state, ships: { ...state.ships, [own.shipId]: action === 'allow-docking' ? { ...ship, docking: 'allowed' } : ship } }
      }
      const ship = Object.values(state.ships).find(entry => entry.shipId + ':entry' === targetId)
      const { onShip, docked, deck } = around
      if (!ship || posture(avatar) !== 'standing') return null
      // In flight only two docked ships have doors that lead somewhere. The other one is within reach through one's own.
      // At the station every docked ship has one, too.
      if (ship.flight && !(deck ? deck.moored.includes(ship) : docked && (ship === onShip || ship === docked && onShip!.door !== 'closed'))) return null
      const at = ship.flight || deck ? undefined : around.inFrame(ship.frame)
      if (!ship.flight && !at) return null
      const placing = deck ? mooring(ship)! : at ? { at } : ship === docked ? DOCKED : { at: [0, 0] as const }
      const position = into(placing, around.start)
      if (Math.hypot(...minus(position, SCOUT_POINTS.entry)) > SCOUT_ENTRY_REACH_M + 1e-9) return null
      const { door, ...rest } = ship
      const opened = action === 'open'
      if (opened === (door !== 'closed')) return state
      if (!opened && [around.start, ...around.people.map(({ x, y }): Point2 => [x, y])]
        .some(point => occupiesScoutEntry(into(placing, point)))) return null
      return { ...state, ships: { ...state.ships, [ship.shipId]: opened ? rest : { ...rest, door: 'closed' } } }
    },
  }
}
