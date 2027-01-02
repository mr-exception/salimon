import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { Db } from 'mongodb'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { Overloaded, workQueue } from '../admission'
import { gatewayLimits, type ConnectionEnd, type GameplayAuthority, type GameplayConnection, type GameplayTransport } from '../gameplay-network/gateway'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { STABILIZER_ID } from '../crafting/equipment'
import { gearJobTicks } from '../crafting/gear-bench'
import { resourceInventoryUsage } from '../crafting/resourceInventory'
import { FABRICATOR_TICKS } from '../crafting/scoutFabricator'
import type { FieldJournal } from '../exploration/journal-custody'
import { isPhysicalAction, type CargoView, type GameplayIntent, type GameplayResult, type GearView, type LifetimeView, type LootView, type MachineView, type ShipView, type VisibleEntity } from '../gameplay-network/protocol'
import { occasionalLog } from '../log'
import { validatePowerLedger } from '../power/powerLedger'
import { scoutFuelCatalog } from '../power/scoutFuelCatalog'
import type { Run } from '../characters/presence'
import { inviteeRegion } from '../characters/transfer-invitation'
import type { CheckpointedRegion } from '../simulation/checkpoint-runtime'
import type { SimulationTick } from '../simulation/scheduler'
import { decidingRegion } from '../simulation/critical-operations'
import type { openCheckpointedSimulation, Universe } from '../simulation/runtime'
import { depositItems, type Cargo, type StoredCargo } from '../ship/item-custody'
import { storeUsable, type ShipMachines } from '../ship/machines'
import { podView } from '../ship/live-pod'
import { moduleView, upgradeView } from '../ship/scout-modules'
import { METER } from '../survival/survival'
import { noStartingSite } from '../characters/provisioning'
import { approvedWorlds, publishedWorlds } from '../world/catalog'
import { openPool, readyPlaces } from '../universe/pool'
import { arrivalSiteId, outcropDepletion } from '../world/outcrop-depletion'
import { shipKey } from '../ship/ship-custody'
import { openWorldRegistry, worldDefinition, worldReference, type DocumentSource, type WorldRegistry } from '../world/registry'
import { number, decode } from '../crafting/exact'
import { wornInventory, type Exposure } from './exposure'
import { flightStatus, stationPort } from './flights'
import { lockerBuilt, UTILITY_LOCKER } from '../ship/utility-locker'
import { liveUniverse, liveWorld } from './observation'
import { openJointTurns } from './joint'
import { dueOfferAbroad, offerOf, requestView } from './offers'
import { partners, tradeView } from './trades'
import { openOnlineRegion, type OnlineRegionOptions, type Partner } from './region'
import { operationBudget } from './operation-budget'
import { operationWindowRenewalMs, operationWindows } from './operation-window'
import { besideShip, unitViews } from './stabilizing'
import { posture } from './walking'
import { autopilotView } from './autopilot'
import { hullsOf, inWorld, isForecast, lifecycleScope, type LifecycleEffect, type LifecycleRequest, type LiveFlight, type LiveLoot, type OnlineCommand, type OnlineState, type World } from './region-state'

type Simulation = Awaited<ReturnType<typeof openCheckpointedSimulation>>
type Region = CheckpointedRegion<OnlineState, OnlineCommand, LifecycleEffect>
type Frame = World['ships'][string]['frame']
type Reply = Exclude<Awaited<ReturnType<GameplayAuthority['admit']>>, string>

/** One planet's region and its world as last published. */
interface Home {
  readonly region: Awaited<ReturnType<typeof openOnlineRegion>>
  readonly catalogRevision: string
  view?: { readonly tick: string; readonly fence: number; readonly world: OnlineState }
  publishedAt: Date
}

/** The world at one tick. */
interface Seen { readonly tick: SimulationTick; readonly world: OnlineState }

interface OnlineGameplayOptions {
  readonly transferKey: Uint8Array
  readonly limits: GameplayTransport['limits']
  /** How far a character sees other characters and Scouts, inside or outside a hull. */
  readonly visibility: { readonly distanceM: number }
  readonly graceSeconds?: number
  readonly clock?: Clock
  /** The planets that run, by default the published ones. `root` is where their documents are. */
  readonly worlds?: { readonly registry: WorldRegistry; readonly root?: DocumentSource }
  /** The regions in which new runs begin, by default only the first one. */
  readonly startingRegions?: readonly string[]
  /** How many starts are kept ready in them. */
  readonly readyStarts?: number
}

const frameId = ({ kind, regionId, supportId }: Pick<Frame, 'kind' | 'regionId' | 'supportId'>) =>
  kind === 'ship-local' ? 'ship:' + supportId : kind === 'wreck-local' ? 'wreck:' + supportId : kind === 'station-local' ? 'station:' + supportId : 'planet:' + regionId

/** Most markers, and most containers of loot, that one snapshot shows, nearest first. It bounds the message where many are together. */
const maxVisible = 64

/** The ship, wreck, station or ground chart that a walk names, or nothing for any other frame. */
function supportOf(id: string, regionId: string): { readonly shipId: string | null; readonly chart?: string } | undefined {
  const hull = ['ship:', 'wreck:', 'station:'].find(kind => id.startsWith(kind))
  if (hull) return { shipId: id.slice(hull.length) }
  const zone = 'planet:' + regionId
  return id === zone ? { shipId: null } : id.startsWith(zone + ':') ? { shipId: null, chart: id.slice(zone.length + 1) } : undefined
}

const lootView = ({ lootId, revision, contents: { items, equipment, grams } }: LiveLoot, { grade, expiresAtTick }: LifetimeView): LootView =>
  ({ id: lootId, grade, expiresAtTick, revision: String(revision), items, grams, ...(equipment.length && { gear: equipment as readonly GearView[] }) })

const scannerView = ({ measured, ...found }: { readonly bodies: readonly string[]; readonly powered: boolean; readonly measured: string }, journal: FieldJournal | undefined) =>
  ({ ...found, chart: { bodies: measured, routes: String(journal?.routes.revision ?? 0) } })

const exposureView = ({ meters, harm = [] }: Exposure) =>
  ({ radiation: meters ? number(decode(meters.radiation)) : 0, poison: meters ? number(decode(meters.poison)) : 0, harm })

/** How a ship or wreck away from the ground moves. */
function flightView(flight: LiveFlight): NonNullable<VisibleEntity['flight']> {
  const { motion: { velocityMps: velocity }, heading, docked, spin } = flight, port = stationPort(flight)
  return { status: flightStatus(flight), velocity, heading, ...(docked !== undefined && { dockedTo: docked }), ...(port !== undefined && { port }), ...(spin && { spin }) }
}

function contents({ revision, inventory }: Cargo): CargoView {
  const { items, capacityGrams, capacitySlots, equipment } = inventory
  // Destroyed modules only keep their identity from being used again.
  const gear = equipment?.instances.filter(({ location }) => location.kind !== 'destroyed') as readonly GearView[] | undefined
  return { revision: String(revision), items, ...resourceInventoryUsage(inventory, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG),
    capacityGrams, capacitySlots, ...(gear?.length && { gear }) }
}

const machineView = (job: { readonly id: number; readonly recipeId: string; readonly remainingTicks: number; readonly powerPaused: boolean } | null,
  ticks: number, output: MachineView['output'] | null): MachineView => ({
  ...(job && { job: { id: job.id, recipeId: job.recipeId, progress: 1 - job.remainingTicks / ticks, paused: job.powerPaused } }),
  ...(output && { output: { jobId: output.jobId, recipeId: output.recipeId } }) })

/** What the pilot of a ship sees of the stabilizers in its storage, on its hull and on the one beside. */
function stabilizersView(stores: readonly StoredCargo[], world: World, shipId: string): ShipView['stabilizers'] {
  const own = world.ships[shipId], beside = besideShip(hullsOf(world), shipId), program = own?.stabilizing?.program
  const stored = stores.flatMap(({ inventory: { equipment } }) => equipment?.instances ?? []).filter(({ definitionId }) => definitionId === STABILIZER_ID)
  return { allowed: own?.stabilizers === 'allowed', stored: stored.map(({ id, remaining }) => ({ id, remaining })), hull: unitViews(own?.units, shipId),
    ...(beside && { beside: { shipId: beside.shipId, allowed: beside.stabilizers === 'allowed', hull: unitViews(beside.units, shipId), ...(program && { program }) } }) }
}

/** What the ship's own panels show aboard. */
function shipView(stores: readonly StoredCargo[], machines: ShipMachines, world: World, contactId: (shipId: string, subject: string) => string): ShipView {
  const { power, fuel, fabricator, bench, modules, pod, locker } = machines
  const { shipId, revision } = stores[0]!, own = world.ships[shipId]
  const stock: Record<string, number> = {}
  // Machines take from every store that is in use.
  for (const { containerId, inventory: { items } } of stores) {
    if (!storeUsable(machines, containerId, shipId)) continue
    for (const [id, count] of Object.entries(items)) stock[id] = (stock[id] ?? 0) + count
  }
  return { id: shipId, revision: String(revision), stock, chargeJ: Math.floor(validatePowerLedger(power) / 60), capacityJ: Math.floor(power.capacityQ / 60),
    fuel: fuel.queue.map(slot => slot && { itemId: slot.itemId,
      remaining: 1 - Number(slot.generatedJ60) / (60 * scoutFuelCatalog(fuel.catalogVersion).get(slot.itemId).yieldJoules) }),
    fabricator: machineView(fabricator.job, FABRICATOR_TICKS, fabricator.tray && { jobId: fabricator.tray.jobId, recipeId: fabricator.tray.itemId }),
    bench: machineView(bench.job, bench.job ? gearJobTicks(bench.job) : 1, bench.tray),
    modules: { core: moduleView(modules, 'core'), thruster: moduleView(modules, 'thruster'), storage: upgradeView(modules, 'storage'), pod: podView(pod!) },
    ...(own && (own.autopilot || own.flight?.run) && { autopilot: autopilotView(own, subject => contactId(shipId, subject)) }),
    docking: own?.docking ?? 'refused', stabilizers: stabilizersView(stores, world, shipId),
    ...(locker && { locker: { items: locker.items, progress: locker.completedTicks / UTILITY_LOCKER.ticks } }) }
}

function visible(kind: VisibleEntity['kind'], id: string, revision: number | string, frame: Pick<Frame, 'kind' | 'regionId' | 'supportId' | 'position'>): VisibleEntity {
  const [x, y, z] = frame.position.map(metres => String(metres === 0 ? 0 : metres)) as [string, string, string]
  // Support-local positions stay inside the origin cell of their frame.
  return { id, kind, revision: String(revision), position: { frameId: frameId(frame), cells: ['0', '0', '0'], offsets: [x, y, z] } }
}

/** Bind authenticated gameplay connections to canonical characters in the live regions. */
export async function openOnlineGameplay(db: Db, options: OnlineGameplayOptions,
  open: (regions: readonly Region[], universe: Universe) => Promise<Simulation>) {
  const { distanceM } = options.visibility
  if (!(distanceM > 0)) throw Error('Invalid visibility distance')
  const waiting = new Map<string, (reply: Reply, reason?: string) => void>()
  const looking = new Map<string, (seen: Seen) => void>()
  /** Connection ends that a region has not heard of yet. */
  const ended = new Map<string, { readonly home: Home; readonly request: Extract<LifecycleRequest, { kind: 'lost' | 'outage' }> }>()
  /** The regions that know each connection. */
  const attached = new Map<string, Set<Home>>()
  /** The region that each connection is in since its character last entered. */
  const inside = new Map<string, Home>()
  /** Connections whose character a transfer took to another region, until that region has shown it. Meanwhile they see what they saw last. */
  const arriving = new Map<string, { readonly from: Home; readonly view: NonNullable<Home['view']>; readonly tick: string }>()
  let checking = false, lastChecked: string | undefined
  /** Where the operations that are being decided right now belong. */
  const underway = new Map<string, { readonly home: Promise<Home>; users: number }>()
  /** Connections whose character is in the world. */
  const playing = new Set<string>()
  /** The marker that each connection wants to be led to. */
  const followed = new Map<string, string>()
  const listeners = new Set<(sees: (connectionId: string) => boolean) => void>()
  const logUnavailable = occasionalLog(10_000)
  const limits = gatewayLimits(options.limits)
  if (!limits) throw Error('Invalid gameplay limits')
  const budget = operationBudget(limits)
  // Forecasts share the thread that runs the world, so one at a time computes. Nobody waits longer than the connection allows.
  const forecasts = workQueue({ running: 1, waiting: 16, waitMs: Math.ceil(limits.ownerRequestMs / 2) })

  const { registry, root } = options.worlds ?? { registry: publishedWorlds }
  const { reference, worlds } = await openWorldRegistry(registry, root)
  const { startingRegions = [worlds[0]!.bundle.regionId] } = options
  if (!startingRegions.length || startingRegions.some(regionId => !worlds.some(({ bundle }) => bundle.regionId === regionId))) throw Error('Runs can only begin in a region that runs')
  const waitMs = Math.ceil(limits.ownerRequestMs / 2)
  const joint = openJointTurns<Partner>({ waitMs, waiting: 16 })
  const shared: Pick<OnlineRegionOptions, 'settled' | 'looked' | 'joint' | 'publications'> = {
    joint, publications: worlds.map(({ bundle }) => worldReference(bundle)),
    settled(token, { accepted, result, reason }) {
      waiting.get(token)?.({ status: accepted ? 'accepted' : 'rejected', ...(result && { result: result as GameplayResult }) }, reason)
      waiting.delete(token)
    },
    looked(token, tick, world) {
      looking.get(token)?.({ tick, world })
      looking.delete(token)
    },
  }
  const homes = await Promise.all(worlds.map(async world => {
    const { regionId } = world.bundle
    const home: Home = { catalogRevision: world.source.worldRevision, publishedAt: new Date(0), region: await openOnlineRegion(db, world, { ...options, ...shared,
      checkpointAgeMs() {
        const metrics = simulation.metrics()[regionId]
        return metrics && 'checkpointAgeMs' in metrics ? Number(metrics.checkpointAgeMs) : Infinity
      },
      published(tick, state) {
        home.view = { ...tick, world: state }
        home.publishedAt = new Date()
        reportEnded()
        for (const listener of listeners) listener(connectionId => homeOf(connectionId) === home)
        checkOffers()
      } }) }
    return home
  }))
  const first = homes[0]!
  // One window serves every region. It carries the name of the first one, so windows from before the others stay valid.
  const windows = operationWindows(options.transferKey, first.region.id, () => (options.clock ?? utcClock).now().getTime())
  const simulation = await open(homes.map(({ region }) => region), worlds.length === 1 ? worldReference(worlds[0]!.bundle) : reference)
  // Every site of a running planet was checked when its documents were opened. What can change is checked here and again by the region that gives it away.
  const pool = openPool(db, worlds, startingRegions, { target: options.readyStarts, async supplied({ bundle, sites }, siteId) {
    const depletion = outcropDepletion(db, worldReference(bundle), arrivalSiteId(bundle.bodyId))
    return db.client.withSession(async session => {
      for (const supply of sites.find(({ id }) => id === siteId)!.supplies) if (supply.initialGrams - await depletion.removedGrams(supply, session) < supply.itemGrams) return false
      return true
    })
  }, now: () => (options.clock ?? utcClock).now() })
  const refill = () => pool.refill().catch(error => { logUnavailable('refill', 'warn', 'core.starter_pool_failed', {}, error); return 0 })
  try { await pool.reconcile() } catch (error) {
    await simulation.close().catch(() => undefined)
    throw error
  }
  // What blocked a site can go away by itself.
  const refilling = setInterval(() => { void refill() }, 60_000)
  refilling.unref()
  const homeOf = (connectionId: string) => inside.get(connectionId) ?? first
  const homeNamed = (regionId: string) => homes.find(({ region }) => region.id === regionId)

  /** A connection end must reach the owner even if admission is briefly full. */
  function reportEnded() {
    for (const [key, { home, request }] of ended) {
      try { simulation.admit(home.region.id, request, [lifecycleScope]) } catch { continue }
      ended.delete(key)
    }
  }

  function attach({ connectionId, signal }: GameplayConnection, home: Home) {
    const known = attached.get(connectionId)
    if (known) {
      known.add(home)
      return
    }
    const regions = new Set([home])
    const end = () => {
      attached.delete(connectionId)
      playing.delete(connectionId)
      inside.delete(connectionId)
      arriving.delete(connectionId)
      followed.delete(connectionId)
      for (const home of regions) ended.set(home.region.id + ' ' + connectionId, { home, request: { kind: signal.reason as ConnectionEnd, connectionId } })
      reportEnded()
    }
    if (signal.aborted) return end()
    attached.set(connectionId, regions)
    signal.addEventListener('abort', end, { once: true })
  }

  /** Let a region hold still while another one decides something that concerns both. */
  const holdStill = ({ region }: Home) => (turn: string) => { simulation.admit(region.id, { kind: 'hold', joint: turn }, [lifecycleScope]) }

  /** The connection belongs to the region of its character as soon as the transfer there is durable. */
  function follow(connection: GameplayConnection, from: Home, to: Home, tick: string) {
    const { connectionId } = connection
    if (from.view) arriving.set(connectionId, { from, view: from.view, tick })
    inside.set(connectionId, to)
    attach(connection, to)
  }

  /** The other region that an intent of a pod offer concerns. Its own region refuses what is wrong with it. */
  async function otherHome(intent: GameplayIntent, connection: GameplayConnection, home: Home) {
    if (homes.length === 1) return undefined
    let regionId: string | undefined
    if (intent.kind === 'submit-transfer') regionId = await inviteeRegion(db, options.transferKey, intent.code, (options.clock ?? utcClock).now()) ?? undefined
    else if (intent.kind === 'confirm-transfer-death') regionId = homes.find(({ view }) => view && Object.hasOwn(view.world.avatars, intent.runId))?.region.id
    else if (intent.kind === 'review-transfer' || intent.kind === 'commit-transfer') {
      const offer = ownAvatar(connection, home.view)?.transferRequest
      if (offer?.proposalId === intent.proposalId) regionId = offer.hostRegionId
    }
    return regionId === undefined || regionId === home.region.id ? undefined : homeNamed(regionId)
  }

  /** Check the next offer between two regions that ran out, or for which something changed in either one. */
  function checkOffers() {
    if (homes.length === 1 || checking) return
    for (const { region, view } of homes) {
      const due = view && dueOfferAbroad(view.world, view.fence, view.tick, regionId => homeNamed(regionId)?.view?.world)
      // The outcome of the last check does not show yet.
      const now = region.id + ' ' + due?.tick
      if (!due || now === lastChecked) continue
      const host = homeNamed(due.avatar.transferRequest!.hostRegionId!)!
      checking = true
      lastChecked = now
      joint.run(host.region, holdStill(host), async turn => { simulation.admit(region.id, { ...due, joint: turn }, [lifecycleScope]) })
        // Nothing was decided, so the reason for the check is still there.
        .catch(error => { if (simulation.ready()) logUnavailable('check-offer', 'warn', 'core.offer_check_failed', { regionId: region.id }, error) })
        .finally(() => { checking = false })
      return
    }
  }

  /** The region of the living character of an account. A client never names it. */
  async function livingHome(accountId: string) {
    if (homes.length === 1) return first
    const run = await db.collection<Run>('characters').findOne({ accountId, version: 1, status: 'alive' }, { projection: { 'frame.regionId': 1 } })
    if (!run) return first
    const home = homeNamed(run.frame.regionId)
    if (!home) throw Error('The region of a living character does not run')
    return home
  }

  /** Each region keeps its own record of operations. So ask one that was named before in the region that decided it,
   * wherever its player is now. Both of two requests at the same time go to the same region, which decides once. */
  async function inDecidingRegion<T>(accountId: string, operationId: string, usual: Home, ask: (home: Home) => Promise<T>) {
    if (homes.length === 1) return ask(usual)
    const key = JSON.stringify([accountId, operationId])
    const entry = underway.get(key) ?? { users: 0, home: decidingRegion(db, homes.map(({ region }) => region.id), accountId, operationId)
      .then(regionId => regionId === undefined ? usual : homeNamed(regionId)!) }
    underway.set(key, entry)
    entry.users++
    try { return await ask(await entry.home) } finally { if (!--entry.users) underway.delete(key) }
  }

  /** The character that a connection controls, by default in the published world. */
  function ownAvatar({ accountId, connectionId }: Pick<GameplayConnection, 'accountId' | 'connectionId'>, seen = homeOf(connectionId).view) {
    return seen && Object.values(seen.world.avatars).find(avatar =>
      inWorld(avatar, seen.fence) && avatar.accountId === accountId && avatar.connectionId === connectionId && !avatar.grace)
  }

  /** The open regions in an order that only the server knows, and that is the same for every try of one request. Each order is as likely as any other. */
  function startingHomes(accountId: string, operationId: string) {
    const place = ({ region }: Home) => createHmac('sha256', options.transferKey).update(JSON.stringify(['salimon.starting-planet.v1', region.id, accountId, operationId])).digest('hex')
    return startingRegions.map(regionId => homeNamed(regionId)!)
      .map(home => ({ home, at: place(home) })).sort((a, b) => a.at < b.at ? -1 : 1).map(({ home }) => home)
  }

  function unavailable(connectionId: string, intent: string, error: unknown) {
    logUnavailable(intent, 'warn', 'core.request_unavailable', { connectionId, intent, region: simulation.metrics()[homeOf(connectionId).region.id] }, error)
    return 'unavailable' as const
  }

  /** New runs that are being decided. A repeated request waits for the same answer. */
  const beginning = new Map<string, Promise<Reply>>()
  const starts = { begun: 0, withoutPlace: 0, recentMs: [] as number[] }
  /** How long a player waits before asking again when no start is ready. */
  const noStart: Reply = { status: 'unavailable', result: { kind: 'no-start', retryAfterS: 30 } }
  /** Give an account a ready start. One request creates one run at most: its first region and the receipt of the run keep its name, and both are asked first.
   * Nothing is prepared here. Without a ready start the answer says so, nothing is written, and the same request can be repeated. */
  async function beginRun(accountId: string, name: string, replayOnly: boolean, current: () => boolean, ask: (home: Home, attempt?: string) => Promise<{ readonly answer: Reply; readonly refusal?: string }>): Promise<Reply> {
    const receipt = await db.collection<{ _id: string; command: { intent: { kind: string } }; result: GameplayResult }>('character_operation_receipts').findOne({ _id: shipKey(accountId, name) })
    if (receipt?.command.intent.kind === 'starter-provision') return { status: 'accepted', result: { kind: 'provisioned', ...receipt.result } }
    const decided = await decidingRegion(db, homes.map(({ region }) => region.id), accountId, name)
    if (decided !== undefined || replayOnly) {
      const { answer, refusal } = await ask(homeNamed(decided ?? first.region.id)!)
      if (replayOnly || refusal !== noStartingSite) return answer
    }
    let attempt = decided === undefined ? undefined : randomUUID()
    for (let round = 0; round < 3; round++) {
      for (const home of startingHomes(accountId, name)) {
        const ready = await readyPlaces(db, home.region.id)
        if (!ready.length) continue
        if (!current()) return { status: 'unavailable' }
        const { answer, refusal } = await ask(home, attempt)
        attempt = randomUUID()
        if (refusal !== noStartingSite) return answer
        await pool.refused(ready)
      }
      if (!await refill()) break
    }
    return noStart
  }

  /** Planets that no client contains. Outcrops, starting places and seeds stay here. */
  const definitions = new Map(worlds.filter(({ bundle }) => !approvedWorlds.bundles.some(({ bodyId }) => bodyId === bundle.bodyId)).map(world => [world.source.worldRevision, worldDefinition(world)]))

  const authority: GameplayAuthority = {
    ready: () => simulation.ready() && homes.every(({ view }) => view !== undefined),
    windows: { issue: windows.issue, renewMs: operationWindowRenewalMs },

    async admit(connection, { intent, sequence, operationId }) {
      if (!connection.current()) return 'rejected'
      const { accountId, sessionId, connectionId } = connection
      const home = homeOf(connectionId), { region, view } = home
      if (intent.kind === 'move' || intent.kind === 'walk-to' || intent.kind === 'approach') {
        const support = intent.kind === 'walk-to' ? supportOf(intent.frameId, region.id) : { shipId: null }
        if (!playing.has(connectionId) || support === undefined) return 'rejected'
        // Walking never waits for a lifecycle request to settle.
        try {
          simulation.admit(region.id, { kind: 'move', connectionId, sequence,
            ...(intent.kind === 'approach' ? { approach: intent.targetId, route: 'planning' as const } : intent.kind === 'move' ? { direction: [intent.x, intent.y] as const }
              : { destination: { ...support, point: [intent.x, intent.y] as const }, route: 'planning' as const }) }, ['walk:' + connectionId])
        } catch (error) { return unavailable(connectionId, intent.kind, error) }
        return 'accepted'
      }
      if (intent.kind === 'sync') return 'rejected'
      if (intent.kind === 'read-notebook' || intent.kind === 'read-chart' || intent.kind === 'follow-marker') {
        const own = playing.has(connectionId) ? ownAvatar(connection) : undefined
        if (!view || !own) return 'rejected'
        if (intent.kind === 'read-notebook') {
          const page = region.fieldwork.page(view.world, own.runId, intent.section, intent.from)
          return page ? { status: 'accepted', result: { ...page } } : 'rejected'
        }
        if (intent.kind === 'read-chart') {
          // Like the scanner, only the owner in the pilot seat reads it.
          const shipId = region.scannerInUse(own)
          const page = shipId === undefined ? undefined : intent.section === 'routes' ? region.fieldwork.routes(view.world, own.runId, intent.from)
            : region.scanner.measured(view.world, shipId, region.planetFrameId, intent.from)
          return page ? { status: 'accepted', result: { ...page } } : 'rejected'
        }
        if (intent.markerId === null) followed.delete(connectionId)
        else if (region.fieldwork.owns(view.world, own.runId, intent.markerId)) followed.set(connectionId, intent.markerId)
        else return 'rejected'
        return 'accepted'
      }
      if (isForecast(intent)) {
        if (!playing.has(connectionId)) return 'rejected'
        if (!budget.forecast(accountId)) return 'limited'
        try {
          return await forecasts.run(async () => {
            // The world of now, and not the last published one, which can lag behind what this player already did.
            const token = randomUUID()
            const seen = new Promise<Seen | undefined>(resolve => {
              looking.set(token, resolve)
              connection.signal.addEventListener('abort', () => { looking.delete(token); resolve(undefined) }, { once: true })
            })
            simulation.admit(region.id, { kind: 'look', token }, ['walk:' + connectionId])
            const now = await seen, own = now && ownAvatar(connection, { ...now.tick, world: now.world })
            const result = own && await region.forecast(intent, own, now.tick, now.world)
            return result ? { status: 'accepted', result: result as GameplayResult } : 'rejected'
          })
        } catch (error) { return error instanceof Overloaded ? 'limited' : unavailable(connectionId, intent.kind, error) }
      }
      const physical = intent.kind === 'interact' && isPhysicalAction(intent.action)
      const admission = intent.kind === 'enter' ? 'new' : windows.admission(accountId, operationId!)
      // A physical action has no record that could tell its outcome, so it is never taken twice.
      if (admission === 'invalid' || physical && admission === 'replay') return 'rejected'
      const name = operationId ?? connectionId + ':' + sequence
      if (physical && budget.known(accountId, name)) return 'unavailable'
      if (!budget.operation(accountId, name, admission === 'replay')) return 'limited'
      // Entry belongs to one connection. Every other operation can be retried from a later one.
      const identity = createHash('sha256').update(JSON.stringify(intent.kind === 'enter' ? ['enter', connectionId, sequence] : ['client', operationId])).digest('hex')
      let refusal: string | undefined
      async function ask(home: Home, turn?: string, attempt?: string): Promise<Reply> {
        const token = randomUUID(), { region } = home
        const reply = new Promise<Reply>(resolve => waiting.set(token, (reply, reason) => { refusal = reason; resolve(reply) }))
        try {
          if (intent.kind === 'interact' && isPhysicalAction(intent.action)) {
            const { action, targetId } = intent
            simulation.admit(region.id, { kind: 'act', connectionId, token, action, targetId }, ['walk:' + connectionId])
          } else simulation.admit(region.id, { kind: 'intent', token, accountId, sessionId, connectionId, intent, operationId: attempt ?? identity, ...(intent.kind === 'provision' && { runName: identity }),
            ...(admission === 'replay' && { replayOnly: true }), ...(turn !== undefined && { joint: turn }) }, [lifecycleScope])
        } catch (error) {
          waiting.delete(token)
          throw error
        }
        attach(connection, home)
        return reply
      }
      let answer: Reply, entered = home
      try {
        if (physical) answer = await ask(home)
        else if (intent.kind === 'enter') {
          answer = await ask(entered = await livingHome(accountId))
          // The character may have moved while the request was on its way.
          const now = answer.status === 'rejected' ? await livingHome(accountId) : entered
          if (now !== entered && connection.current()) answer = await ask(entered = now)
        } else if (intent.kind === 'provision') {
          const key = JSON.stringify([accountId, identity])
          let run = beginning.get(key)
          if (!run) {
            const asked = performance.now()
            run = beginRun(accountId, identity, admission === 'replay', connection.current, async (home, attempt) => ({ answer: await ask(home, undefined, attempt), refusal }))
              .then(answer => {
                if (answer === noStart) starts.withoutPlace++
                else if (answer.status === 'accepted') {
                  starts.begun++
                  if (starts.recentMs.push(performance.now() - asked) > 200) starts.recentMs.shift()
                }
                return answer
              }).finally(() => { beginning.delete(key) })
            beginning.set(key, run)
          }
          answer = await run
          if (answer.status === 'accepted') void refill()
        } else answer = await inDecidingRegion(accountId, identity, home, async target => {
          const other = target === home ? await otherHome(intent, connection, home) : undefined
          return other ? joint.run(other.region, holdStill(other), turn => ask(home, turn),
            intent.kind === 'commit-transfer' ? (_, { tick }) => follow(connection, home, other, tick.tick) : undefined) : ask(target)
        })
      } catch (error) { return unavailable(connectionId, intent.kind, error) }
      const { status, result } = answer
      if (status === 'accepted' && !connection.signal.aborted) {
        if (intent.kind === 'enter' && result && 'frame' in result) {
          playing.add(connectionId)
          inside.set(connectionId, entered)
        }
        if (intent.kind === 'leave' || intent.kind === 'confirm-logout') playing.delete(connectionId)
      }
      return { status, ...(result && { result }) }
    },

    async observe({ accountId, connectionId }) {
      let home = homeOf(connectionId), { view } = home
      const arrival = arriving.get(connectionId)
      if (arrival && !(view && BigInt(view.tick) > BigInt(arrival.tick))) ({ from: home, view } = arrival)
      else arriving.delete(connectionId)
      const { region, catalogRevision } = home, regionId = region.id
      if (!view) throw Error('Online world has not been published')
      const { tick, fence, world } = view
      const own = ownAvatar({ accountId, connectionId }, view)
      const snapshot = { tick, epochS: world.epochS ?? 0, catalogRevision }
      if (!own) return { regionId, snapshot: { ...snapshot, entities: [] }, interest: new Set(), scanner: new Set() }
      // Each position stays in its own support frame. The snapshot holds every ship and wreck that a frame names.
      const { gathering, fieldwork } = region
      const lying = region.nearest(world, own, distanceM, Object.values(world.loot), maxVisible)
      const { avatars, ships, wrecks, fixed } = region.nearby(world, fence, own, distanceM, [...gathering.deposits, ...lying])
      const markers = region.nearest(world, own, distanceM, Object.values(world.markers), maxVisible)
      const held = world.walks[own.runId]
      const walk = held?.connectionId === connectionId ? held : undefined
      const way = walk && region.way(world, own, walk)
      const scanning = region.scannerInUse(own)
      const { pulsedAt = '0', contacts = [] } = scanning === undefined ? {} : region.scanner.contacts(world, scanning) ?? {}
      const seen = [
        ...avatars.map(avatar => ({ ...visible('character', avatar.runId, avatar.presenceRevision, avatar.frame), posture: posture(avatar) })),
        // The planet does not turn, so flight uses the same axes as the ground, from the planet's centre.
        ...ships.map(({ shipId, frame, door = 'open' as const, flight }) => {
          const locker = world.machines[shipId]?.machines.locker
          return { ...visible('ship', shipId, 0, flight ? { ...frame, position: flight.motion.positionM } : frame), door,
            ...(flight && { flight: flightView(flight) }),
            ...(locker && { locker: lockerBuilt(locker) ? 'built' as const : 'planned' as const }) }
        }),
        ...fixed.map(deposit => {
          if ('lootId' in deposit) return { ...visible('object', deposit.lootId, deposit.revision, deposit.frame), loot: true as const }
          const remaining = gathering.remaining(world, deposit)
          return { ...visible('object', deposit.id, depositItems(deposit) - remaining, deposit.frame), deposit: { itemId: deposit.itemId, remaining } }
        }),
        ...wrecks.map(({ wreckId, frame, flight }) => ({ ...visible('object', wreckId, 0, flight ? { ...frame, position: flight.motion.positionM } : frame), wreck: true as const,
          ...(flight && { flight: flightView(flight) }) })),
        ...markers.map(({ markerId, frame }) => ({ ...visible('object', markerId, 0, frame), marker: true as const })),
      ]
      const found = contacts.map(({ id, positionM, contact }) => ({ ...visible('scanner-contact', id, pulsedAt, { kind: 'planet-fixed', regionId, supportId: '', position: positionM }), contact }))
      const committed = world.cargo[own.runId]
      const cargo = committed && { ...committed, inventory: wornInventory(committed.inventory, own.exposure?.wear) }
      const climate = region.outside(world, own.frame)
      const journal = world.journals[own.runId]
      const marker = followed.get(connectionId)
      const storage = region.storageInReach(world, own)
      const ship = region.shipInUse(world, own)
      const loot = region.lootInReach(lying, own), wreck = region.lifetimes.around(world, own)
      const assigned = world.assigned[own.runId], pod = region.podInReach(world, own)
      const tool = gathering.progress(world, own.runId), offer = homes.reduce<ReturnType<typeof offerOf>>((found, { view }) => found ?? (view && offerOf(view.world, view.fence, own.runId)), undefined)
      const trade = tradeView(world, own.runId), tradeEnd = world.tradeEnds[own.runId], others = partners(world, fence, own)
      return { regionId, snapshot: { ...snapshot, entities: [...seen, ...found], self: { characterId: own.runId,
        lastProcessedInputSequence: walk?.sequence ?? '0', ...(walk?.route && { route: walk.route }), ...(way && { way: { frameId: frameId(way.frame) + (way.chart ? ':' + way.chart : ''), points: way.points } }),
        ...(cargo && { cargo: contents(cargo), ...(cargo.toolUpgrades && { toolUpgrades: cargo.toolUpgrades }) }), ...(storage.length && {
          storage: storage.map(store => ({ id: store.containerId, ...contents(store) })) }), ...(ship && { ship: shipView(ship.stores, ship.machines, world, region.scanner.contactId) }), ...(assigned && { podId: assigned.podId }), ...(pod && { pod }), ...(tool && { gathering: tool }), ...(loot.length && { loot: loot.map(container => lootView(container, wreck ?? region.lifetimes.ofLoot(container))) }), ...(wreck && { wreck }),
        ...(own.vitals && { vitals: { health: own.vitals.health, hunger: own.vitals.hunger / METER, fatigue: own.vitals.fatigue / METER } }),
        ...(climate && { climate }), ...(own.exposure && (own.exposure.meters || own.exposure.harm) && { exposure: exposureView(own.exposure) }),
        ...(scanning !== undefined && { scanner: scannerView(region.scanner.chart(world, scanning), journal) }),
        ...(journal && { notebook: fieldwork.notebook(world, journal, own.runId) }),
        ...(marker && fieldwork.owns(world, own.runId, marker) && { guidance: fieldwork.guidance(world, own, marker) }),
        ...(own.transferRequest && { transferRequest: requestView(own.transferRequest) }), ...(offer && { podOffer: offer }),
        ...(others.length && { partners: others }), ...(trade && { trade }), ...(tradeEnd && { tradeEnd }) } },
      interest: new Set(seen.map(({ id }) => id)), scanner: new Set(found.map(({ id }) => id)) }
    },

    definition: revision => definitions.get(revision),

    onPublished(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  // Nobody can join before the first publication, so the server is not ready until then either.
  return { simulation: { ...simulation,
    starts() {
      const { begun, withoutPlace, recentMs } = starts, sorted = [...recentMs].sort((a, b) => a - b)
      const at = (part: number) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]!) : null
      return { begun, withoutPlace, recent: sorted.length, p50Ms: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99) }
    },
    async close() {
      clearInterval(refilling)
      await pool.settled()
      await simulation.close()
    }, ready: () => authority.ready(),
    observe: () => authority.ready() ? liveUniverse(homes.flatMap(({ view, publishedAt }) => view ? [liveWorld(view.world, view.fence, publishedAt)] : [])) : null }, transport: { authority, limits: options.limits } satisfies GameplayTransport }
}
