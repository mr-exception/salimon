import type { Loot } from '../characters/loot-custody'
import type { LootRetention } from '../loot/valuation'
import type { FieldJournal } from '../exploration/journal-custody'
import type { FieldMarker } from '../exploration/marker-custody'
import { requireScans, type ObservedRoute, type Scan } from '../exploration/chart'
import { recordMark, recordRegionVisit } from '../exploration/field-marks'
import type { FieldMark, RegionVisit } from '../exploration/surface-field'
import type { LifecycleFrame } from '../characters/run-persistence'
import { isTradeIntent, type GameplayIntent, type LifecycleIntent, type PhysicalAction } from '../gameplay-network/protocol'
import type { Vec3 } from '../world/vector'
import type { FreeProgram } from '../flight/free-flight'
import type { MeetingProgram } from '../flight/meeting'
import type { FlightProgram, ShipFlight } from '../flight/scout-flight'
import { SCOUT_LOCKER, SCOUT_POD_BERTH, type Point2 } from '../movement/scout-geometry'
import { CONTACT_GAP_M } from '../movement/step'
import { WALK_RADIUS_M } from '../movement/surface-physics'
import type { PhysicalChunk } from '../simulation/checkpoints'
import type { Cargo, StoredCargo } from '../ship/item-custody'
import { finishLocker } from '../ship/utility-locker'
import { podFailed, type LivePod } from '../ship/live-pod'
import { runMachines, type LiveMachines } from '../ship/machine-custody'
import type { LiveStabilizer } from '../ship/stabilizer-custody'
import type { StabilizerProgram } from '../stabilization/scout-units'
import { freshSurvival, type SurvivalState } from '../survival/survival'
import type { SimulationCommand, SimulationTick } from '../simulation/scheduler'
import { unsettled, type Exposure } from './exposure'
import { editQueue, type Autopilot, type QueueEdit } from './autopilot'
import { crashed, repay } from './flights'
import { endTrade, putTrade, type Trade, type TradeEnd } from './trades'
import { fed } from './vitals'

/** One living online character's place in the world. */
export interface Avatar {
  readonly runId: string
  readonly accountId: string
  readonly actorId: string
  readonly sessionId: string
  readonly connectionId: string
  readonly presenceRevision: number
  /** Owner activation that attached this avatar. Any other owner has no connection for it. */
  readonly fence: number
  readonly frame: LifecycleFrame
  /** The Scout this run owns for life. Only its owner may take its pilot chair. */
  readonly ownedShipId?: string
  readonly seated?: true
  /** Health and tiredness. Absent until the first live tick. */
  readonly vitals?: SurvivalState
  /** Absent while no hazard has left a trace. */
  readonly exposure?: Exposure
  /** The last tick at which it lost health. Exposure that takes no health does not count. */
  readonly damagedAt?: string
  readonly grace?: { readonly expiresAtTick: string }
  /** The open offer of a pod to this character. */
  readonly transferRequest?: PodOffer
}

/** One host offers one pod to the character that holds this. Its durable record decides, and this only shows it. */
export interface PodOffer {
  readonly proposalId: string
  readonly expiresAt: string
  /** The tick at which it ends on the universe clock. */
  readonly expiresAtTick: string
  readonly hostRunId: string
  /** The region of the host and the pod, if it is another one. */
  readonly hostRegionId?: string
  readonly podId: string
  readonly shipId: string
  /** The character asleep in the pod, until the host confirmed its death. */
  readonly offlineDeath?: string
  /** Live facts for which the durable record was last found valid. */
  readonly witness?: string
}

/** A ship away from its site, as it was at one tick. */
export interface LiveFlight extends Omit<ShipFlight, 'program'> {
  readonly tick: string
  readonly program?: FlightProgram | MeetingProgram | FreeProgram
  /** The free program that runs: which one it is, what its owner asked for, when it started, and the energy that it used so far. */
  readonly run?: { readonly id: string; readonly asked: FreeProgram; readonly startTick: string; readonly usedQ: number }
  /** Where its aft opening faces. Absent until a program beside another ship has turned it. */
  readonly aft?: Vec3
  /** The other site that it is landing on. That site is taken from the start of the landing. */
  readonly site?: Vec3
  /** The ship that it is docked to. Both name each other and drift as one body. */
  readonly docked?: string
  /** The port of the station that holds it. The station's motion is published, so it carries the ship along exactly. */
  readonly moored?: { readonly stationId: string; readonly port: string }
  /** How it turns in space, in rad/s. A ship without one holds its direction. */
  readonly spin?: Vec3
  /** It hit the ground away from its site, or too fast to stay whole. */
  readonly down?: { readonly speedMps: number }
}

export interface LandedShip {
  readonly shipId: string
  /** The site it stands on. The site stays closed to others while the ship is away. */
  readonly frame: LifecycleFrame
  /** Present while the ship is away from its site. */
  readonly flight?: LiveFlight
  /** The aft door is open unless closed. */
  readonly door?: 'closed'
  /** Its owner lets other ships dock. */
  readonly docking?: 'allowed'
  /** Its owner lets the ship beside it put stabilizers on this hull and run them. */
  readonly stabilizers?: 'allowed'
  /** Stabilizers on this hull. Its record holds them too, with the wear of its last change. */
  readonly units?: readonly LiveStabilizer[]
  /** Its free flight. Absent until its first free program. */
  readonly autopilot?: Autopilot
  /** What the stabilizers that this ship sent do on another hull. */
  readonly stabilizing?: { readonly hullId: string; readonly program: StabilizerProgram }
}

interface Admission {
  readonly accountId: string
  readonly sessionId: string
  readonly connectionId: string
}

/** What only computes. It is answered from the world at one tick, leaves no record and never waits for an outcome. */
export type ForecastIntent = Extract<LifecycleIntent, { kind: 'forecast-flight' | 'forecast-free' }>
export const isForecast = (intent: GameplayIntent): intent is ForecastIntent => intent.kind === 'forecast-flight' || intent.kind === 'forecast-free'

export type LifecycleRequest =
  | Admission & { readonly kind: 'intent'; readonly token: string; readonly operationId: string;
    /** A new run keeps this name however often its region had to look for a place. */
    readonly runName?: string;
      /** Its window is closed, so it can only find the outcome that it already has. */
      readonly replayOnly?: boolean
      /** The turn in which another region waits for the outcome. */
      readonly joint?: string
      readonly intent: Exclude<LifecycleIntent, ForecastIntent> | Extract<GameplayIntent, { kind: 'enter' | 'interact' }> }
  | { readonly kind: 'lost' | 'outage'; readonly connectionId: string }
  | HoldRequest
  | OfferCheckRequest

/** Keeps the characters and ships of this region as they are until another region has decided something that concerns both. */
export interface HoldRequest { readonly kind: 'hold'; readonly joint: string }

/** Held walking input. It lasts until the same connection replaces it or ends. */
export interface Walk {
  readonly connectionId: string
  readonly sequence: string
  readonly direction?: Point2
  /** A chosen spot, in the axes of a ship or wreck, which `shipId` names, or of a ground chart. */
  readonly destination?: { readonly shipId: string | null; readonly chart?: string; readonly point: Point2 }
  /** Something to walk to instead of a spot, so that it can be used. */
  readonly approach?: string
  readonly route?: 'planning' | 'moving' | 'arrived' | 'failed'
  /** The planned way, in the axes of the ground chart that it was planned on. */
  readonly waypoints?: readonly Point2[]
  readonly chart?: string
}

export type MoveCommand = Walk & { readonly kind: 'move' }

/** A physical action that settles at its tick without a durable transaction. */
export interface ActCommand {
  readonly kind: 'act'
  readonly connectionId: string
  readonly token: string
  readonly action: PhysicalAction
  readonly targetId: string
}

/** Asks for the world as it is at its tick, for an answer that changes nothing. It never waits for an outcome. */
export interface LookCommand {
  readonly kind: 'look'
  readonly token: string
}

export type OnlineCommand = LifecycleRequest | MoveCommand | ActCommand | LookCommand

/** A held gathering tool. Like walking input, it lasts until its connection ends and is never recovered. */
export interface Gathering {
  readonly connectionId: string
  /** The outcrop being worked. */
  readonly depositId?: string
  /** A finished item is waiting for its durable outcome. */
  readonly settling?: true
  /** Why work last ended without the player asking. */
  readonly stopped?: 'moved' | 'depleted' | 'full' | 'refused' | 'exhausted' | 'no-tool'
}

/** An outcrop that someone has worked. Partial work belongs to one character and holds no item. */
export interface DepositState {
  readonly depositId: string
  readonly remaining: number
  readonly work: Readonly<Record<string, number>>
}

/** Everything one character dropped at one place, as last committed. Anyone may take from it. */
export interface LiveLoot {
  readonly lootId: string
  readonly revision: number
  readonly frame: LifecycleFrame
  readonly contents: Loot
  /** The tick at which its lifetime ends. Null in a wreck, whose own lifetime counts, and while nothing may end it. */
  readonly expiresAt: string | null
}

/** What is left of a crashed ship where it hit the ground, or an abandoned one that circles the planet. */
export interface LiveWreck {
  readonly wreckId: string
  /** The ship that it was. An abandoned one never was anybody's, so it has the ID of the wreck. */
  readonly shipId: string
  /** Where it was when it became a wreck. */
  readonly frame: LifecycleFrame
  /** The tick from which its lifetime counts. */
  readonly createdAt: string
  /** Present while it circles the planet. Nothing aboard works, so it never has a program. */
  readonly flight?: LiveFlight
  /** Stabilizers on its hull. Its record holds them too, with the wear of its last change. */
  readonly units?: readonly LiveStabilizer[]
  /** What its own parts add to its grade. */
  readonly structure: Parameters<LootRetention['evaluate']>[0]
}

/** A ship or wreck as it was at one pulse. */
export interface Sighting {
  readonly shipId: string
  readonly as: 'ship' | 'wreck' | 'station'
  readonly positionM: Vec3
  /** Flying ships and wrecks and the station only. */
  readonly velocityMps?: Vec3
}

/** One finished work cycle, with the balances it was finished against. */
export interface GatherRequest {
  readonly kind: 'gather'
  readonly avatar: Avatar
  readonly depositId: string
  readonly remaining: number
  readonly carriedRevision: number
  readonly work: number
}

/** A character that came into another surface region than its latest visit names. */
export interface VisitRequest {
  readonly kind: 'visit'
  readonly avatar: Avatar
  readonly revision: number
  readonly visit: RegionVisit
}

/** A ship that hit the ground too fast, as of the tick it did. */
export interface CrashEvent { readonly kind: 'crash'; readonly shipId: string; readonly tick: string }

/** A pod that lost its power or its last condition with an offline character inside. */
export interface PodFailureEvent { readonly kind: 'pod-failure'; readonly shipId: string; readonly podId: string; readonly runId: string; readonly tick: string }

/** Loot or a wreck whose lifetime is over. */
export type ExpiryRequest = { readonly kind: 'expire-loot' } & ({ readonly lootId: string; readonly revision: number } | { readonly wreckId: string })

/** An abandoned Scout comes into view, in a period that brought none yet. */
export interface OrbitalWreckRequest { readonly kind: 'orbital-wreck'; readonly period: number }

/** An open pod offer that ran out, or for which something changed. */
export interface OfferCheckRequest {
  readonly kind: 'check-offer'
  readonly joint?: string
  /** The character that the pod is offered to. */
  readonly avatar: Avatar
  readonly proposalId: string
  readonly expired: boolean
  readonly witness: string
  readonly tick: string
}

/** A queued free program whose time has come. */
export interface QueuedStartRequest { readonly kind: 'start-queued'; readonly shipId: string; readonly programId: string; readonly revision: number }

type AvatarEvent = { readonly kind: 'disconnect' | 'expire' | 'die'; readonly avatar: Avatar }

export interface LifecycleEffect {
  readonly request: Extract<LifecycleRequest, { kind: 'intent' }> | HoldRequest | AvatarEvent | CrashEvent | PodFailureEvent | GatherRequest | VisitRequest | ExpiryRequest | OrbitalWreckRequest | OfferCheckRequest | QueuedStartRequest
  /** Physical facts at the causal tick. No other lifecycle outcome can settle before this one. */
  readonly world: World
  /** Ship machines after their work at the causal tick. */
  readonly machines: Machines
  readonly loot: OnlineState['loot']
  /** What a trade request is decided from. */
  readonly trading?: Pick<OnlineState, 'trades' | 'tradeEnds' | 'cargo'>
  /** What scanners found, for a free program that has to know what is around, and for a route between observed places. */
  readonly sensed?: Pick<OnlineState, 'scans' | 'sightings'>
}

export interface World {
  /** Where the station is at this tick. It follows from the universe clock and is never stored. */
  readonly stationM?: Vec3
  /** The universe clock at this tick, in seconds from the reference epoch of the published motion. It is never stored either. */
  readonly epochS?: number
  readonly avatars: Readonly<Record<string, Avatar>>
  readonly ships: Readonly<Record<string, LandedShip>>
  /** Their records are canonical. Only the motion of those that circle the planet is checkpointed. */
  readonly wrecks: Readonly<Record<string, LiveWreck>>
}

export type Machines = Readonly<Record<string, LiveMachines>>

export interface OnlineState extends World {
  readonly machines: Machines
  /** The latest period that brought an abandoned Scout. */
  readonly wreckPeriod?: number
  /** The last tick that machines ran under this owner. It is never checkpointed. */
  readonly machineTick?: string
  readonly queue: readonly LifecycleRequest[]
  /** Energy that each ship's thrust used, which also wore its thrusters, and whether it gave the rest back, since the pending outcome began. Never checkpointed. */
  readonly thrust: Readonly<Record<string, { readonly quanta: number; readonly released: boolean }>>
  /** Transient input by run. It is never checkpointed or recovered. */
  readonly walks: Readonly<Record<string, Walk>>
  readonly tools: Readonly<Record<string, Gathering>>
  readonly deposits: Readonly<Record<string, DepositState>>
  /** Public loot on the ground, aboard ships and in wrecks. It is never checkpointed, because its records are canonical. */
  readonly loot: Readonly<Record<string, LiveLoot>>
  /** Physical markers in the ground. Like loot, they are never checkpointed. */
  readonly markers: Readonly<Record<string, FieldMarker>>
  readonly scans: Readonly<Record<string, Scan>>
  /** Every ship and wreck at the ticks of pulses that a scanner still remembers. */
  readonly sightings: Readonly<Record<string, readonly Sighting[]>>
  /** Committed inventories of characters that entered under this owner. Entering always reads them again. */
  readonly cargo: Readonly<Record<string, Cargo>>
  /** Committed ship storage that each of those characters may use, read again on entering. */
  readonly storage: Readonly<Record<string, readonly StoredCargo[]>>
  /** The pod that each of those characters is assigned to, and the ship it is in, read again on entering. */
  readonly assigned: Readonly<Record<string, AssignedPod>>
  /** Committed private journals of those characters, read again on entering. */
  readonly journals: Readonly<Record<string, FieldJournal>>
  /** Direct trades between two characters. They reserve nothing, are never checkpointed and end with this owner. */
  readonly trades: Readonly<Record<string, Trade>>
  /** How the last trade of each character ended, until its next one. */
  readonly tradeEnds: Readonly<Record<string, TradeEnd>>
}

export interface AssignedPod { readonly podId: string; readonly shipId: string }

/** Durable recovery overlay for one lifecycle outcome. */
export interface WorldChange {
  readonly avatars?: readonly Avatar[]
  /** Runs whose position and seat this outcome did not set. They may have moved on while it settled. */
  readonly inPlace?: readonly string[]
  readonly removed?: readonly string[]
  /** Ships as this outcome left them. A ship in flight goes on from the tick it names. */
  readonly ships?: readonly LandedShip[]
  /** Ships that no longer exist. */
  readonly destroyed?: readonly string[]
  readonly cargo?: readonly (Cargo & { readonly runId: string })[]
  /** Everything one character may use, replacing what was known. */
  readonly access?: { readonly runId: string; readonly storage: readonly StoredCargo[] }
  readonly stored?: readonly StoredCargo[]
  readonly machines?: readonly LiveMachines[]
  /** Changes of what ships still have to fly. The ships fly on meanwhile. */
  readonly queues?: readonly { readonly shipId: string; readonly edit: QueueEdit }[]
  /** Ships in flight at the causal tick, for the machines above, each with the hull it is docked to. Live ships have flown on since then. */
  readonly flown?: readonly LandedShip[]
  /** Machines of the ships above that this outcome did not change. Only recovery needs them. */
  readonly powered?: readonly LiveMachines[]
  /** What the hull of a ship carries now. Everything else about that ship went on meanwhile. */
  readonly hulls?: readonly { readonly shipId: string; readonly units: readonly LiveStabilizer[] }[]
  /** The pod that a character has from now on, or null without one. Whoever had it before lost it. */
  readonly assigned?: { readonly runId: string; readonly pod: AssignedPod | null }
  /** Pods whose offline occupant or condition this outcome set, beside the machines above. */
  readonly pods?: readonly { readonly shipId: string; readonly sleeper: string | null; readonly power?: LivePod['power'] }[]
  /** A character that ate one ration. */
  readonly fed?: string
  /** Containers as this outcome left them. An empty one is gone. */
  readonly loot?: readonly LiveLoot[]
  /** A marker that this outcome placed or renamed. */
  readonly marker?: FieldMarker
  /** What a destroyed ship left behind, or the abandoned Scout of a period. */
  readonly wreck?: LiveWreck
  readonly wreckPeriod?: number
  /** A wreck whose lifetime ended, with everything in it. */
  readonly gone?: string
  /** The whole journal of a character that enters. */
  readonly journal?: FieldJournal & { readonly runId: string }
  /** One new or updated entry of a journal, with the revision that it made. */
  readonly noted?: { readonly runId: string; readonly revision: number } & ({ readonly mark: FieldMark } | { readonly visit: RegionVisit } | { readonly route: ObservedRoute })
  /** A trade that started or got other terms. */
  readonly trade?: Trade
  readonly tradeEnd?: { readonly trade: Trade; readonly outcome: TradeEnd['outcome'] }
  readonly gathered?: { readonly runId: string; readonly depositId: string; readonly remaining: number; readonly work: number }
}

/** Lifecycle outcomes settle one at a time, so every effect sees the preceding one. */
export const lifecycleScope = 'character-lifecycle'
export const emptyWorld: OnlineState = { avatars: {}, ships: {}, machines: {}, queue: [], thrust: {}, walks: {}, tools: {}, deposits: {}, loot: {}, markers: {}, wrecks: {}, scans: {}, sightings: {}, cargo: {}, storage: {}, assigned: {}, journals: {}, trades: {}, tradeEnds: {} }

type Hulls = Pick<World, 'ships' | 'wrecks'>

/** A wreck as the hull that it is. Nobody owns it, so nobody can refuse to let others dock or to turn it. Its aft opening has
 * no door, but it leads nowhere while it drifts alone. */
function wreckHull({ wreckId: shipId, frame, flight, units }: LiveWreck): LandedShip {
  return { shipId, frame, ...(flight && { flight, docking: 'allowed', stabilizers: 'allowed', ...(flight.docked === undefined && { door: 'closed' }) }), ...(units && { units }) }
}
/** The same wreck after its hull moved or changed. */
function wreckAs({ flight: _, units: __, ...wreck }: LiveWreck, { flight, units }: LandedShip): LiveWreck {
  return { ...wreck, ...(flight && { flight }), ...(units && { units }) }
}
/** The ship or wreck with an ID. */
export function hullById({ ships, wrecks }: Hulls, id: string): LandedShip | undefined {
  if (Object.hasOwn(ships, id)) return ships[id]
  return Object.hasOwn(wrecks, id) ? wreckHull(wrecks[id]!) : undefined
}

const known = new WeakMap<World['ships'], { readonly wrecks: World['wrecks']; readonly hulls: World['ships'] }>()
/** Every ship, and every wreck that circles the planet, which flies, docks and turns like one. */
export function hullsOf({ ships, wrecks }: Hulls): World['ships'] {
  const before = known.get(ships)
  if (before?.wrecks === wrecks) return before.hulls
  const flying = Object.values(wrecks).filter(({ flight }) => flight)
  const hulls = flying.length ? { ...ships, ...Object.fromEntries(flying.map(wreck => [wreck.wreckId, wreckHull(wreck)])) } : ships
  known.set(ships, { wrecks, hulls })
  return hulls
}
/** The same world with these hulls. */
export function withHulls<Before extends Hulls>(world: Before, hulls: World['ships']): Before {
  if (hulls === hullsOf(world)) return world
  const ships: Record<string, LandedShip> = {}
  let { wrecks } = world
  for (const [id, hull] of Object.entries(hulls)) {
    const wreck = wrecks[id]
    if (!wreck) ships[id] = hull
    else if (hull.flight !== wreck.flight || hull.units !== wreck.units) wrecks = { ...wrecks, [id]: wreckAs(wreck, hull) }
  }
  return { ...world, ships, wrecks }
}

export const inWorld = (avatar: Avatar | undefined, fence: number): avatar is Avatar => avatar?.fence === fence

/** Admit walking input at once and lifecycle requests one at a time. */
export function stepOnline(state: Readonly<OnlineState>, tick: SimulationTick,
  commands: readonly SimulationCommand<OnlineCommand>[], blocked: ReadonlySet<string>,
  due: (state: OnlineState, tick: string) => { state: OnlineState; request?: GatherRequest | VisitRequest | ExpiryRequest | OrbitalWreckRequest | OfferCheckRequest | QueuedStartRequest } = state => ({ state })) {
  const queue = [...state.queue]
  const walks = { ...state.walks }
  const tools = { ...state.tools }
  const stop = (connectionId: string) => {
    for (const [runId, walk] of Object.entries(walks)) if (walk.connectionId === connectionId) delete walks[runId]
    for (const [runId, tool] of Object.entries(tools)) if (tool.connectionId === connectionId) delete tools[runId]
  }
  for (const { command } of commands) {
    if (command.kind === 'act' || command.kind === 'look') continue
    if (command.kind !== 'move') {
      if (command.kind === 'lost' || command.kind === 'outage') stop(command.connectionId)
      queue.push(command)
      continue
    }
    const { kind, ...walk } = command
    const avatar = Object.values(state.avatars).find(entry =>
      inWorld(entry, tick.fence) && !entry.grace && entry.connectionId === walk.connectionId)
    if (avatar) walks[avatar.runId] = walk
  }
  if (blocked.has(lifecycleScope)) return { state: { ...state, queue, walks, tools }, effects: [] }
  const { ships, wrecks } = state
  let { avatars } = state
  let request: LifecycleEffect['request'] | undefined
  // Nobody aboard can act before the crash is settled.
  const wrecked = Object.values(ships).find(crashed)
  if (wrecked) request = { kind: 'crash', shipId: wrecked.shipId, tick: wrecked.flight!.tick }
  const failing = !request && Object.values(state.machines).find(({ machines: { pod } }) => pod && podFailed(pod))
  if (failing) request = { kind: 'pod-failure', shipId: failing.shipId, podId: failing.machines.pod!.power.podId,
    runId: failing.machines.pod!.occupant!.runId, tick: tick.tick }
  const dead = !request && Object.values(avatars).find(avatar => inWorld(avatar, tick.fence) && avatar.vitals?.health === 0)
  if (dead) request = { kind: 'die', avatar: dead }
  const expired = !request && Object.values(avatars).find(avatar => inWorld(avatar, tick.fence) && avatar.grace &&
    BigInt(tick.tick) >= BigInt(avatar.grace.expiresAtTick))
  if (expired) request = { kind: 'expire', avatar: expired }
  while (!request && queue.length) {
    const next = queue.shift()!
    if (next.kind === 'intent' || next.kind === 'hold' || next.kind === 'check-offer') { request = next; continue }
    const { connectionId } = next, avatar = Object.values(avatars).find(entry =>
      inWorld(entry, tick.fence) && !entry.grace && entry.connectionId === connectionId)
    if (!avatar) continue
    if (next.kind === 'lost') request = { kind: 'disconnect', avatar }
    // Core dropped the connection. Withdraw the avatar as a restart would, with no grace and no loss.
    else avatars = { ...avatars, [avatar.runId]: { ...avatar, fence: 0 } }
  }
  let next: OnlineState = { ...state, avatars, queue, walks, tools }
  if (!request) ({ state: next, request } = due(next, tick.tick))
  // No outcome is pending, so what thrust used is already part of these machines.
  next = { ...next, thrust: {} }
  return { state: next,
    effects: request ? [{ entities: [lifecycleScope], payload: { request, world: { avatars, ships, wrecks, ...(state.stationM && { stationM: state.stationM }) }, machines: state.machines, loot: state.loot,
      ...(request.kind === 'intent' && isTradeIntent(request.intent) && { trading: { trades: state.trades, tradeEnds: state.tradeEnds, cargo: state.cargo } }),
      ...((request.kind === 'start-queued' || request.kind === 'intent' && ['start-free', 'queue-free', 'record-route'].includes(request.intent.kind)) && { sensed: { scans: state.scans, sightings: state.sightings } }) } }] : [] }
}

/** The published Scout fixtures share this ship-local interaction reach. */
export const podReachM = 1.9

export const inBerth = ({ kind, position: [x, , z] }: LifecycleFrame) => kind === 'ship-local' && x === SCOUT_POD_BERTH[0] && z === SCOUT_POD_BERTH[1]

function occupied(live: LiveMachines, inside: ReadonlyMap<string, string>): LiveMachines {
  const { machines, shipId } = live
  const { pod } = machines
  if (!pod || pod.occupant?.presence === 'offline') return live
  const runId = inside.get(shipId)
  if (pod.occupant?.runId === runId) return live
  return { ...live, machines: { ...machines, pod: { ...pod, occupant: runId === undefined ? null : { runId, presence: 'online' } } } }
}

/** Someone aboard stands where the locker will be, also while their connection is away. */
const blocksLocker = ({ frame: { position: [x, , z] } }: Avatar) =>
  Math.abs(x - SCOUT_LOCKER.x) < SCOUT_LOCKER.halfWidth + WALK_RADIUS_M + CONTACT_GAP_M &&
  Math.abs(z - SCOUT_LOCKER.y) < SCOUT_LOCKER.halfHeight + WALK_RADIUS_M + CONTACT_GAP_M

function assembled(live: LiveMachines, avatars: OnlineState['avatars']): LiveMachines {
  const { shipId, machines } = live
  const locker = machines.locker && finishLocker(machines.locker)
  return locker === machines.locker || Object.values(avatars).some(avatar => avatar.frame.kind === 'ship-local' &&
    avatar.frame.supportId === shipId && blocksLocker(avatar)) ? live : { ...live, machines: { ...machines, locker } }
}

/** Run every ship's machines for one live tick. */
export function stepMachines(state: OnlineState, tick: string): OnlineState {
  let { machines } = state
  const at = BigInt(tick)
  const inside = new Map(Object.values(state.avatars).filter(({ frame }) => inBerth(frame)).map(({ frame, runId }) => [frame.supportId, runId]))
  for (const [shipId, live] of Object.entries(machines)) {
    const next = runMachines(assembled(occupied(live, inside), state.avatars), at - 1n, at)
    if (next !== live) machines = { ...machines, [shipId]: next }
  }
  return { ...state, machines, machineTick: tick }
}

export function applyChange(state: OnlineState, change: WorldChange): OnlineState {
  const avatars = { ...state.avatars }
  const ships = { ...state.ships }
  const walks = { ...state.walks }
  const tools = { ...state.tools }
  const deposits = { ...state.deposits }
  const cargo = { ...state.cargo }
  let storage = { ...state.storage }
  let assigned = { ...state.assigned }
  const journals = { ...state.journals }
  let loot = { ...state.loot }
  let { trades } = state, tradeEnds = { ...state.tradeEnds }
  for (const changed of change.avatars ?? []) {
    const { runId, fence } = changed
    const present = avatars[runId]
    // The character stayed awake while the outcome settled. During recovery the outcome is the later one.
    const { exposure, damagedAt, ...others } = changed
    const avatar = present?.vitals && present.vitals.activeTicks > (changed.vitals?.activeTicks ?? 0)
      ? { ...others, vitals: present.vitals, ...(present.exposure && { exposure: present.exposure }), ...(present.damagedAt !== undefined && { damagedAt: present.damagedAt }) } : changed
    if (present?.fence === fence && change.inPlace?.includes(runId)) {
      const { seated, ...rest } = avatar
      avatars[runId] = { ...rest, frame: present.frame, ...(present.seated && { seated: true }) }
      continue
    }
    avatars[runId] = avatar
    // Earlier input does not carry a relocated character onward.
    const walk = walks[runId]
    if (walk) walks[runId] = { connectionId: walk.connectionId, sequence: walk.sequence }
  }
  for (const runId of change.removed ?? []) {
    delete avatars[runId]
    delete walks[runId]
    delete tools[runId]
    delete cargo[runId]
    delete storage[runId]
    delete assigned[runId]
    delete journals[runId]
    delete tradeEnds[runId]
  }
  if (change.trade) ({ trades, tradeEnds } = putTrade({ trades, tradeEnds }, change.trade))
  if (change.tradeEnd) ({ trades, tradeEnds } = endTrade({ trades, tradeEnds }, change.tradeEnd.trade, change.tradeEnd.outcome))
  const { machineTick } = state
  const recovering = machineTick === undefined
  const wrecks = { ...state.wrecks, ...(change.wreck && { [change.wreck.wreckId]: change.wreck }) }
  for (const ship of [...(recovering ? change.flown ?? [] : []), ...change.ships ?? []]) {
    const wreck = wrecks[ship.shipId]
    if (wreck) wrecks[ship.shipId] = wreckAs(wreck, ship)
    else ships[ship.shipId] = ship
  }
  for (const { shipId, edit } of change.queues ?? []) if (ships[shipId]) ships[shipId] = editQueue(ships[shipId], edit)
  const refitted = <Hull extends LandedShip | LiveWreck>({ units: _, ...hull }: Hull, units: readonly LiveStabilizer[]) => ({ ...hull, ...(units.length && { units }) })
  for (const { shipId, units } of change.hulls ?? []) {
    const wreck = wrecks[shipId]
    if (wreck) wrecks[shipId] = refitted(wreck, units)
    else ships[shipId] = refitted(ships[shipId]!, units)
  }
  for (const { runId, ...carried } of change.cargo ?? []) {
    cargo[runId] = carried
    const avatar = avatars[runId]
    if (avatar?.exposure?.wear) avatars[runId] = { ...avatar, exposure: unsettled(avatar.exposure, carried.inventory) }
  }
  if (change.access) storage[change.access.runId] = change.access.storage
  if (change.assigned) {
    const { runId, pod } = change.assigned
    assigned = Object.fromEntries(Object.entries(assigned).filter(([holder, { podId }]) => holder !== runId && podId !== pod?.podId))
    if (pod) assigned[runId] = pod
  }
  if (change.journal) {
    const { runId, ...journal } = change.journal
    journals[runId] = journal
  }
  const { noted } = change
  // During recovery nobody has entered yet, and entering reads the committed journal.
  const journal = noted && journals[noted.runId]
  if (journal) {
    const { runId, revision } = noted
    journals[runId] = 'mark' in noted ? { ...journal, marks: { revision, entries: recordMark(journal.marks.entries, noted.mark) } }
      : 'route' in noted ? { ...journal, routes: { revision, entries: [...journal.routes.entries, noted.route] } }
      : { ...journal, visits: { revision, entries: recordRegionVisit(journal.visits.entries, noted.visit) } }
  }
  const machines = { ...state.machines, ...(recovering && Object.fromEntries((change.powered ?? []).map(live => [live.shipId, live]))) }
  for (const live of change.machines ?? []) {
    // The outcome holds the machines at its causal tick. They kept running while it settled.
    // During recovery nothing ran, and downtime earns no progress.
    const ran = !recovering && live.since ? runMachines(live, BigInt(live.since.tick), BigInt(machineTick)) : live
    // A ship that this outcome placed flies on from there, so thrust since then never happened.
    const used = recovering || change.ships?.some(({ shipId }) => shipId === live.shipId) ? undefined : state.thrust[live.shipId]
    machines[live.shipId] = used ? { ...ran, machines: repay(ran.machines, used) } : ran
  }
  for (const { shipId, sleeper, power } of change.pods ?? []) {
    const live = machines[shipId], pod = live?.machines.pod
    if (pod) machines[shipId] = { ...live, machines: { ...live.machines, pod: { ...pod, ...(power && { power }),
      occupant: sleeper === null ? null : { runId: sleeper, presence: 'offline' } } } }
  }
  for (const container of change.loot ?? []) {
    if (container.contents.grams) loot[container.lootId] = container
    else delete loot[container.lootId]
  }
  const markers = change.marker ? { ...state.markers, [change.marker.markerId]: change.marker } : state.markers
  if (change.gone !== undefined) {
    delete wrecks[change.gone]
    loot = Object.fromEntries(Object.entries(loot).filter(([, { frame }]) => frame.kind !== 'wreck-local' || frame.supportId !== change.gone))
  }
  const scans = { ...state.scans }
  for (const shipId of change.destroyed ?? []) {
    // What lay aboard belongs to the wreck now.
    loot = Object.fromEntries(Object.entries(loot).filter(([, { frame }]) => frame.kind !== 'ship-local' || frame.supportId !== shipId))
    delete ships[shipId]
    delete machines[shipId]
    delete scans[shipId]
    assigned = Object.fromEntries(Object.entries(assigned).filter(([, pod]) => pod.shipId !== shipId))
    storage = Object.fromEntries(Object.entries(storage).map(([runId, stores]) => [runId, stores.filter(store => store.shipId !== shipId)]))
  }
  // Recovery records from before live machines hold one container without a list.
  for (const stored of [change.stored ?? []].flat()) {
    // Everyone who may use the container sees it change. Containers of one ship share its revision.
    storage = Object.fromEntries(Object.entries(storage).map(([runId, stores]) => {
      const current = stores.map(store => store.shipId !== stored.shipId ? store : store.containerId === stored.containerId ? stored : { ...store, revision: stored.revision })
      const added = stores.some(({ shipId }) => shipId === stored.shipId) && !current.includes(stored)
      return [runId, added ? [...current, stored] : current]
    }))
  }
  const eater = change.fed === undefined ? undefined : avatars[change.fed]
  // The meal adds to the condition of now, which may be later than the one it was decided from.
  if (eater) avatars[eater.runId] = { ...eater, vitals: fed(eater.vitals ?? freshSurvival()) }
  if (change.gathered) {
    const { runId, depositId, remaining, work: spent } = change.gathered
    const { [runId]: before = 0, ...others } = deposits[depositId]?.work ?? {}
    // After a crash, the checkpoint can hold less work than the item took.
    const left = Math.max(0, before - spent)
    deposits[depositId] = { depositId, remaining, work: remaining ? { ...others, ...(left && { [runId]: left }) } : {} }
    const tool = tools[runId]
    if (tool) {
      const { settling, ...rest } = tool
      tools[runId] = rest
    }
  }
  return { ...state, avatars, ships, machines, walks, tools, deposits, loot, markers, wrecks, scans, cargo, storage, assigned, journals, trades, tradeEnds,
    ...(change.wreckPeriod !== undefined && { wreckPeriod: change.wreckPeriod }) }
}

const codecVersion = 1
const chunkNames = { ships: 'landed-scouts', characters: 'avatars', 'planetary-regions': 'starter-zone',
  scheduler: 'lifecycle' } as const

const sorted = <T>(entries: Readonly<Record<string, T>>) =>
  Object.keys(entries).sort().map(key => entries[key]!)

export function captureOnline(state: Readonly<OnlineState>): PhysicalChunk[] {
  const contents = { ships: sorted(state.ships), characters: sorted(state.avatars), 'planetary-regions': sorted(state.deposits), scheduler: sorted(state.machines) }
  return (Object.keys(chunkNames) as (keyof typeof chunkNames)[]).map(kind => ({ kind, name: chunkNames[kind],
    payload: Buffer.from(JSON.stringify({ version: codecVersion, entries: contents[kind],
      ...(kind === 'ships' && { scans: state.scans, sightings: state.sightings, wrecks: sorted(state.wrecks).filter(({ flight }) => flight),
        ...(state.wreckPeriod !== undefined && { wreckPeriod: state.wreckPeriod }) }) })).toString('base64') }))
}

/** `through` is the tick of the checkpoint. Nothing in it can be later. */
export function restoreOnline(chunks: readonly PhysicalChunk[], through?: string): OnlineState {
  const names = Object.entries(chunkNames)
  if (chunks.length !== names.length) throw Error('Unsupported online region checkpoint')
  const contents = names.map(([kind, name]) => {
    const chunk = chunks.find(value => value.kind === kind && value.name === name)
    const value = chunk && JSON.parse(Buffer.from(chunk.payload, 'base64').toString('utf8')) as
      { version: number; entries: unknown[] } & Partial<Pick<OnlineState, 'scans' | 'sightings' | 'wreckPeriod'>> & { wrecks?: readonly LiveWreck[] }
    if (value?.version !== codecVersion || !Array.isArray(value.entries)) throw Error('Unsupported online region checkpoint')
    return value
  })
  const entries = contents.map(value => value.entries)
  // Older checkpoints do not have all of these.
  const { scans = {}, sightings = {}, wrecks = [], wreckPeriod } = contents[0]!
  requireScans(scans, through)
  const ships = entries[0] as LandedShip[]
  const avatars = entries[1] as Avatar[]
  const deposits = entries[2] as DepositState[]
  const machines = entries[3] as LiveMachines[]
  return { ...emptyWorld, scans, sightings, wrecks: Object.fromEntries(wrecks.map(wreck => [wreck.wreckId, wreck])), ...(wreckPeriod !== undefined && { wreckPeriod }), machines: Object.fromEntries(machines.map(live => [live.shipId, live])), ships: Object.fromEntries(ships.map(ship => [ship.shipId, ship])),
    avatars: Object.fromEntries(avatars.map(avatar => [avatar.runId, avatar])),
    deposits: Object.fromEntries(deposits.map(deposit => [deposit.depositId, deposit])) }
}

type Refit = (live: LiveMachines) => LiveMachines

/** Change the ship machines inside a stored checkpoint and leave its other contents alone. */
export function refitChunks(chunks: readonly PhysicalChunk[], refit: Refit) {
  const state = restoreOnline(chunks)
  return captureOnline({ ...state,
    machines: Object.fromEntries(Object.entries(state.machines).map(([shipId, live]) => [shipId, refit(live)])) })
}

/** Change the ship machines inside one stored outcome. */
export function refitRecovery(recovery: string, refit: Refit) {
  const change = JSON.parse(recovery) as WorldChange
  return change.machines ? JSON.stringify({ ...change, machines: change.machines.map(refit) }) : recovery
}
