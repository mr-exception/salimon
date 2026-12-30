import { createHash, randomUUID } from 'node:crypto'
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
import { isPhysicalAction, type CargoView, type GameplayResult, type GearView, type LifetimeView, type LootView, type MachineView, type ShipView, type VisibleEntity } from '../gameplay-network/protocol'
import { occasionalLog } from '../log'
import { validatePowerLedger } from '../power/powerLedger'
import { scoutFuelCatalog } from '../power/scoutFuelCatalog'
import type { CheckpointedRegion } from '../simulation/checkpoint-runtime'
import type { SimulationTick } from '../simulation/scheduler'
import type { openCheckpointedSimulation } from '../simulation/runtime'
import { depositItems, type Cargo, type StoredCargo } from '../ship/item-custody'
import { storeUsable, type ShipMachines } from '../ship/machines'
import { podView } from '../ship/live-pod'
import { moduleView, upgradeView } from '../ship/scout-modules'
import { METER } from '../survival/survival'
import { starterWorldPublication } from '../world/catalog'
import { number, decode } from '../crafting/exact'
import { wornInventory, type Exposure } from './exposure'
import { flightStatus, stationPort } from './flights'
import { lockerBuilt, UTILITY_LOCKER } from '../ship/utility-locker'
import { liveWorld } from './observation'
import { offerOf, requestView } from './offers'
import { partners, tradeView } from './trades'
import { openOnlineRegion } from './region'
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

/** The world at one tick. */
interface Seen { readonly tick: SimulationTick; readonly world: OnlineState }

interface OnlineGameplayOptions {
  readonly transferKey: Uint8Array
  readonly limits: GameplayTransport['limits']
  /** How far a character sees other characters and Scouts, inside or outside a hull. */
  readonly visibility: { readonly distanceM: number }
  readonly graceSeconds?: number
  readonly clock?: Clock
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

/** Bind authenticated gameplay connections to canonical characters in the live starter region. */
export async function openOnlineGameplay(db: Db, options: OnlineGameplayOptions,
  open: (region: Region) => Promise<Simulation>) {
  const { distanceM } = options.visibility
  if (!(distanceM > 0)) throw Error('Invalid visibility distance')
  const waiting = new Map<string, (reply: Reply) => void>()
  const looking = new Map<string, (seen: Seen) => void>()
  const ended = new Map<string, Extract<LifecycleRequest, { kind: 'lost' | 'outage' }>>()
  const attached = new Set<string>()
  /** Connections whose character is in the world. */
  const playing = new Set<string>()
  /** The marker that each connection wants to be led to. */
  const followed = new Map<string, string>()
  const listeners = new Set<() => void>()
  let view: { readonly tick: string; readonly fence: number; readonly world: OnlineState } | undefined
  let publishedAt = new Date(0)
  const limits = gatewayLimits(options.limits)
  if (!limits) throw Error('Invalid gameplay limits')
  const budget = operationBudget(limits)
  // Forecasts share the thread that runs the world, so one at a time computes. Nobody waits longer than the connection allows.
  const forecasts = workQueue({ running: 1, waiting: 16, waitMs: Math.ceil(limits.ownerRequestMs / 2) })

  const region = await openOnlineRegion(db, {
    ...options,
    checkpointAgeMs() {
      const metrics = simulation.metrics()[region.id]
      return metrics && 'checkpointAgeMs' in metrics ? Number(metrics.checkpointAgeMs) : Infinity
    },
    settled(token, { accepted, result }) {
      waiting.get(token)?.({ status: accepted ? 'accepted' : 'rejected', ...(result && { result: result as GameplayResult }) })
      waiting.delete(token)
    },
    looked(token, tick, world) {
      looking.get(token)?.({ tick, world })
      looking.delete(token)
    },
    published(tick, state) {
      view = { ...tick, world: state }
      publishedAt = new Date()
      reportEnded()
      for (const listener of listeners) listener()
    },
  })
  const windows = operationWindows(options.transferKey, region.id, () => (options.clock ?? utcClock).now().getTime())
  const simulation = await open(region)
  const onPlanet = (position: Frame['position']) => ({ kind: 'planet-fixed' as const, regionId: region.id, supportId: '', position })

  /** A connection end must reach the owner even if admission is briefly full. */
  function reportEnded() {
    for (const [connectionId, request] of ended) {
      try { simulation.admit(region.id, request, [lifecycleScope]) } catch { return }
      ended.delete(connectionId)
    }
  }

  function attach({ connectionId, signal }: GameplayConnection) {
    if (attached.has(connectionId)) return
    attached.add(connectionId)
    signal.addEventListener('abort', () => {
      attached.delete(connectionId)
      playing.delete(connectionId)
      followed.delete(connectionId)
      ended.set(connectionId, { kind: signal.reason as ConnectionEnd, connectionId })
      reportEnded()
    }, { once: true })
  }

  /** The character that a connection controls, by default in the published world. */
  function ownAvatar({ accountId, connectionId }: Pick<GameplayConnection, 'accountId' | 'connectionId'>, seen = view) {
    return seen && Object.values(seen.world.avatars).find(avatar =>
      inWorld(avatar, seen.fence) && avatar.accountId === accountId && avatar.connectionId === connectionId && !avatar.grace)
  }

  const logUnavailable = occasionalLog(10_000)
  function unavailable(connectionId: string, intent: string, error: unknown) {
    logUnavailable(intent, 'warn', 'core.request_unavailable', { connectionId, intent, region: simulation.metrics()[region.id] }, error)
    return 'unavailable' as const
  }

  const authority: GameplayAuthority = {
    ready: () => simulation.ready() && view !== undefined,
    windows: { issue: windows.issue, renewMs: operationWindowRenewalMs },

    async admit(connection, { intent, sequence, operationId }) {
      if (!connection.current()) return 'rejected'
      const { accountId, sessionId, connectionId } = connection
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
      const token = randomUUID()
      const reply = new Promise<Reply>(resolve => waiting.set(token, resolve))
      try {
        if (intent.kind === 'interact' && isPhysicalAction(intent.action)) {
          const { action, targetId } = intent
          simulation.admit(region.id, { kind: 'act', connectionId, token, action, targetId }, ['walk:' + connectionId])
        } else simulation.admit(region.id, { kind: 'intent', token, accountId, sessionId, connectionId, intent, ...(admission === 'replay' && { replayOnly: true }),
          // Entry belongs to one connection. Every other operation can be retried from a later one.
          operationId: createHash('sha256').update(JSON.stringify(intent.kind === 'enter'
            ? ['enter', connectionId, sequence] : ['client', operationId])).digest('hex') }, [lifecycleScope])
      } catch (error) {
        waiting.delete(token)
        return unavailable(connectionId, intent.kind, error)
      }
      attach(connection)
      const { status, result } = await reply
      if (status === 'accepted' && !connection.signal.aborted) {
        if (intent.kind === 'enter' && result && 'frame' in result) playing.add(connectionId)
        if (intent.kind === 'leave' || intent.kind === 'confirm-logout') playing.delete(connectionId)
      }
      return { status, ...(result && { result }) }
    },

    async observe({ accountId, connectionId }) {
      if (!view) throw Error('Online world has not been published')
      const { tick, fence, world } = view
      const own = ownAvatar({ accountId, connectionId })
      const snapshot = { tick, epochS: world.epochS ?? 0, catalogRevision: starterWorldPublication.revision }
      if (!own) return { snapshot: { ...snapshot, entities: [] }, interest: new Set(), scanner: new Set() }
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
      const found = contacts.map(({ id, positionM, contact }) => ({ ...visible('scanner-contact', id, pulsedAt, onPlanet(positionM)), contact }))
      const committed = world.cargo[own.runId]
      const cargo = committed && { ...committed, inventory: wornInventory(committed.inventory, own.exposure?.wear) }
      const climate = region.outside(world, own.frame)
      const journal = world.journals[own.runId]
      const marker = followed.get(connectionId)
      const storage = region.storageInReach(world, own)
      const ship = region.shipInUse(world, own)
      const loot = region.lootInReach(lying, own), wreck = region.lifetimes.around(world, own)
      const assigned = world.assigned[own.runId], pod = region.podInReach(world, own)
      const tool = gathering.progress(world, own.runId), offer = offerOf(world, fence, own.runId)
      const trade = tradeView(world, own.runId), tradeEnd = world.tradeEnds[own.runId], others = partners(world, fence, own)
      return { snapshot: { ...snapshot, entities: [...seen, ...found], self: { characterId: own.runId,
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

    onPublished(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  // Nobody can join before the first publication, so the server is not ready until then either.
  return { simulation: { ...simulation, ready: () => authority.ready(),
    observe: () => view && authority.ready() ? liveWorld(view.world, view.fence, publishedAt) : null }, transport: { authority, limits: options.limits } satisfies GameplayTransport }
}
