import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { freshEquipment, type EquipmentState } from '../../../core/src/crafting/equipment.ts'
import { freshGearBench, gearJobTicks } from '../../../core/src/crafting/gear-bench.ts'
import { applyGearCommand } from '../../../core/src/crafting/gear-command.ts'
import { depositGear, withdrawGear } from '../../../core/src/crafting/gear-custody.ts'
import { exchange, overfull } from '../../../core/src/crafting/exchange.ts'
import { nextToolUpgrade } from '../../../core/src/crafting/gear-recipes.ts'
import { moveItems } from '../../../core/src/crafting/resourceGathering.ts'
import { addCountItem, removeCountItem, resourceInventoryUsage, startingResourceInventory, type ResourceInventory } from '../../../core/src/crafting/resourceInventory.ts'
import { FABRICATOR_TICKS, freshFabricator } from '../../../core/src/crafting/scoutFabricator.ts'
import { decodeGameplayCommand, decodeGameplayMessage, encodeGameplayCommand, encodeGameplayMessage, gameplayVersion,
  NOTEBOOK_PAGE, type CargoView, type ChartBody, type GameplayMessage, type GearView, type LootView, type MachineView, type OwnMarker, type FreeFlightEnd, type FreeFlightHold, type FreeFlightProgram, type TradeSideView, type MeetingRefusal, type ShipView, type StabilizerProgram, type SiteRefusal } from '../../../core/src/gameplay-network/protocol.ts'
import type { ObservedRoute } from '../../../core/src/exploration/chart.ts'
import { describeMark, recordMark } from '../../../core/src/exploration/field-marks.ts'
import { LANDMARK_LABELS, type FieldMark, type RegionVisit } from '../../../core/src/exploration/surface-field.ts'
import { MARKER_KIT_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import publication from '../../../core/src/world/publications/starter-zone-s000007-v4.json' with { type: 'json' }
import { validatePowerLedger } from '../../../core/src/power/powerLedger.ts'
import { SCOUT_FUEL_CATALOG_VERSION, scoutFuelCatalog } from '../../../core/src/power/scoutFuelCatalog.ts'
import { installedPod, podView } from '../../../core/src/ship/live-pod.ts'
import { requestMachines, stepShipMachines, storeUsable, type MachineGoods, type MachineRequest } from '../../../core/src/ship/machines.ts'
import { finishLocker, lockerBuilt, lockerStoreId, UTILITY_LOCKER } from '../../../core/src/ship/utility-locker.ts'
import { freshScoutModules, moduleView, upgradeView } from '../../../core/src/ship/scout-modules.ts'
import type { AboardScout, OnlineView } from '../../src/online/world.ts'
import { onlineWorlds } from '../../src/online/worlds.ts'
import type { Ground, NotebookServer } from '../../src/online/notebook.ts'
import type { OwnState, Partner, PanelServer, QuickIntent, PodBinding, PlayerIntent } from '../../src/online/panelServer.ts'

type Receipt = Extract<GameplayMessage, { kind: 'receipt' }>
type Answer = Pick<Receipt, 'status' | 'result'>

const shipId = 'scout-1', storeId = 'cargo:' + shipId

export interface SampleStart {
  readonly items?: Readonly<Record<string, number>>
  readonly stored?: Readonly<Record<string, number>>
  readonly equipment?: EquipmentState
}

function cargoView(inventory: ResourceInventory, revision: number): CargoView {
  const { items, capacityGrams, capacitySlots, equipment } = inventory
  const gear = equipment?.instances as readonly GearView[] | undefined
  return { revision: String(revision), items, ...resourceInventoryUsage(inventory, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG),
    capacityGrams, capacitySlots, ...(gear?.length && { gear }) }
}

/** Let the server answer and publish. It publishes on the shortest timer, and timers of the same length fire in order,
 * so this holds on a slow machine too. */
export async function settle() {
  for (let turns = 0; turns < 5; turns++) await new Promise(resolve => { setTimeout(resolve) })
}

type Point = readonly [number, number, number]
/** A sixth of a circle for the program, and then a full one that is a little higher. The numbers only have the right shape. */
function sampleWay(from: Point, velocity: Point) {
  const speed = Math.hypot(...velocity), radiusM = Math.hypot(...from)
  const arc = (first: number, last: number, higher: (share: number) => number) => Array.from({ length: 33 }, (_, step) => {
    const angle = first + (last - first) * step / 32, reach = radiusM * (1 + higher(step / 32))
    return [step * 100, ...from.map((value, axis) => Math.round(value / radiusM * reach * Math.cos(angle) + velocity[axis]! / speed * reach * Math.sin(angle)))]
  })
  return { path: arc(0, 1, share => share * .05), lap: arc(1, 1 + 2 * Math.PI, () => .05) }
}

/** A stand-in for Core until the game connects to it. It settles requests with Core's own rules, and every message
 * passes through the shared codec. It has no reach, no other players and no database. */
export class SampleServer implements PanelServer, NotebookServer {
  live = true
  readonly world = onlineWorlds[0]
  self: OwnState | undefined
  scout: AboardScout = { world: this.world, positionM: [0, 2_741_085, 0], owned: true, posture: 'standing', closed: false,
    scanner: { bodies: [publication.planet.id, publication.star.id], powered: true, chart: { bodies: '0', routes: '0' }, contacts: [] } }
  clock: Pick<OnlineView, 'tick' | 'epochS'> = { tick: 1, epochS: 0 }
  /** The free flight of the ship, once it has any. */
  autopilot: ShipView['autopilot']
  /** What Core would say about the next free program. */
  freeRefusal: FreeFlightHold | undefined
  ground: Ground | undefined = { placeId: this.world.placeIdOf([31, 2_741_085, 18]), positionM: [31, 2_741_085, 18], landmarks: [{ id: 'west:mineral', label: LANDMARK_LABELS.mineral! }] }
  marks: { revision: number; entries: readonly FieldMark[] } = { revision: 0, entries: [] }
  visits: { revision: number; entries: readonly RegionVisit[] } = { revision: 1, entries: [{ regionId: `site:surface:v1:${this.world.bodyId}:1:1:0:0`, position: [31, 2_741_085, 18] }] }
  markers: { revision: number; entries: readonly OwnMarker[] } = { revision: 0, entries: [] }
  followed: string | null = null
  /** What the scanner measured, and the saved routes. */
  chart: { bodies: { revision: string; entries: readonly ChartBody[] }; routes: { revision: string; entries: readonly ObservedRoute[] } } =
    { bodies: { revision: '0', entries: [] }, routes: { revision: '0', entries: [] } }
  readonly asked: QuickIntent[] = []
  /** What Core would answer to the next requests about pods and logging out. */
  told: Record<string, unknown>[] = []
  binding: PodBinding = { podId: 'pod-1' }
  /** The pod in reach. */
  pod: OwnState['pod'] = { id: 'pod-1', state: 'own' }
  /** The open pod offers that this character made and got. */
  offers: Pick<OwnState, 'podOffer' | 'transferRequest'> = {}
  partners: readonly Partner[] = []
  /** The character's trade, and what the other one carries. */
  trading: Pick<OwnState, 'trade' | 'tradeEnd'> = {}
  theirs: ResourceInventory = { ...startingResourceInventory(), items: { biomass: 5 } }
  characterId = 'run-1'
  health = 200
  hunger = 1
  fatigue = 1
  /** The tool in hand and what it works on. */
  gathering: OwnState['gathering']
  route: OwnState['route']
  /** Items of the outcrops within reach in the picture of the world, nearest first. */
  outcrops: readonly string[] = []
  /** Whether first-use tips are on. */
  tips = false
  /** Where the character stands, and what that does to it. */
  surroundings: Pick<OwnState, 'climate' | 'exposure'> = {}
  inReach = true
  /** What Core would say about the next chosen landing site. */
  siteRefusal: SiteRefusal | undefined
  meetingRefusal: MeetingRefusal | undefined
  docking: ShipView['docking'] = 'refused'
  stabilizers: ShipView['stabilizers'] = { allowed: false, stored: [], hull: [] }
  /** Someone stands where the locker will be. */
  mountBlocked = false
  /** What happens to the next answers: `hold` keeps them, `lose` drops the connection after settling, `drop` before it. */
  network: 'up' | 'hold' | 'lose' | 'drop' | 'busy' | 'limit' = 'up'
  readonly requests: { readonly intent: PlayerIntent; readonly operationId: string }[] = []
  carriedRevision = 4
  shipRevision = 7
  toolUpgrades: readonly string[] = []
  loot: readonly LootView[] = []
  /** The wreck around the character. */
  wreck: OwnState['wreck']
  goods: MachineGoods
  #held: (() => void)[] = []
  readonly #answers = new Map<string, Answer>()
  readonly #listeners = new Set<() => void>()

  constructor({ items = {}, stored = {}, equipment = freshEquipment() }: SampleStart = {}) {
    this.goods = {
      inventory: { ...startingResourceInventory(), items, equipment },
      stores: { [storeId]: { id: storeId, shipId, capacityGrams: 50_000, capacitySlots: 12, items: stored, quantities: {} } },
      machines: {
        power: { version: 1, revision: 0, capacityQ: 3_600_000_000_000, freeQ: 2_520_000_000_000, safetyTargetQ: 180_000_000_000, safetyQ: 180_000_000_000, reservations: [] },
        fuel: { catalogVersion: SCOUT_FUEL_CATALOG_VERSION, maxWatts: 20_000_000, queue: [null, null, null, null, null], converted: {} },
        systemsWatts: 5000, fabricator: freshFabricator(), bench: freshGearBench(), modules: freshScoutModules(),
        pod: installedPod({ power: { version: 1, podId: 'pod-1', durability: 311_040_001, operational: true, rating: { watts: 2, wearPerTick: 1, maximumDurability: 311_040_001, priority: 1 } } }),
      },
    }
    this.publish()
  }

  subscribe(listener: () => void) {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  newOperationId() { return crypto.randomUUID() }

  async request(intent: PlayerIntent, operationId: string): Promise<Answer> {
    const sequence = String(this.requests.length + 1)
    const sent = decodeGameplayCommand(encodeGameplayCommand({ version: 23, kind: 'command', sequence, intent, operationId })).intent as PlayerIntent
    this.requests.push({ intent: sent, operationId })
    const { network } = this
    if (network === 'busy') return { status: 'unavailable' }
    if (network === 'limit') return { status: 'limited' }
    if (network === 'drop') { this.disconnect(); throw Error('Connection lost') }
    if (network === 'hold') await new Promise<void>(resolve => { this.#held.push(resolve) })
    // A repeated operation reports its first outcome.
    const answer = this.#answers.get(operationId) ?? this.#settle(sent, operationId)
    this.#answers.set(operationId, answer)
    if (network === 'lose') { this.disconnect(); throw Error('Connection lost') }
    const { status, result } = decodeGameplayMessage(encodeGameplayMessage({ version: 23, kind: 'receipt', sequence, operationId, ...answer })) as Receipt
    // Core sends the receipt first and the new snapshot right after it.
    setTimeout(() => this.publish())
    return { status, ...(result && { result }) }
  }

  async ask(intent: QuickIntent): Promise<Answer> {
    this.asked.push(intent)
    if (this.network !== 'up') throw Error('Connection lost')
    if (intent.kind === 'follow-marker') {
      this.followed = intent.markerId
      setTimeout(() => this.publish())
      return { status: 'accepted' }
    }
    if (intent.kind === 'read-chart') {
      if (!this.self?.scanner) return { status: 'rejected' }
      const { section, from } = intent, { revision, entries } = this.chart[section]
      return { status: 'accepted', result: { kind: 'chart', section, revision, from, total: entries.length, entries: entries.slice(from, from + NOTEBOOK_PAGE) } }
    }
    const { section, from } = intent, { revision, entries } = this[section]
    return { status: 'accepted', result: { kind: 'notebook', section, revision: String(revision), from, total: entries.length, entries: entries.slice(from, from + NOTEBOOK_PAGE) } }
  }

  release() {
    this.network = 'up'
    for (const resolve of this.#held.splice(0)) resolve()
  }

  disconnect() {
    this.live = false
    this.#notify()
  }

  reconnect() {
    this.network = 'up'
    this.live = true
    this.publish()
  }

  step(ticks: number) {
    let { machines } = this.goods
    for (let tick = 0; tick < ticks; tick++) {
      if (machines.locker && !this.mountBlocked) machines = { ...machines, locker: finishLocker(machines.locker) }
      machines = stepShipMachines(machines, shipId)
    }
    this.goods = { ...this.goods, machines }
    this.publish()
  }

  publish() {
    if (!this.live) return
    const { inventory, stores, machines } = this.goods
    const opened = Object.values(stores).filter(({ id }) => id !== lockerStoreId(shipId) || lockerBuilt(machines.locker))
    const self: OwnState = { characterId: this.characterId, lastProcessedInputSequence: '0', cargo: cargoView(inventory, this.carriedRevision),
      ...(this.loot.length && { loot: this.loot }), ...(this.wreck && { wreck: this.wreck }), ...(this.toolUpgrades.length && { toolUpgrades: this.toolUpgrades }), vitals: { health: this.health, hunger: this.hunger, fatigue: this.fatigue }, ...(this.gathering && { gathering: this.gathering }), ...(this.route && { route: this.route }), ...this.surroundings,
      notebook: { marks: String(this.marks.revision), visits: String(this.visits.revision), markers: String(this.markers.revision) },
      ...(this.followed && { guidance: { markerId: this.followed, distanceM: 0, direction: [0, 0] } }), ship: this.#ship(),
      ...(this.binding.podId && { podId: this.binding.podId }), ...(this.pod && { pod: this.pod }), ...this.offers,
      ...(this.partners.length && { partners: this.partners.map(({ id }) => id) }), ...this.trading,
      ...(this.inReach && { storage: opened.map(({ id, items = {}, equipment, capacityGrams, capacitySlots = 0 }) =>
        ({ id, ...cargoView({ items, quantities: {}, capacityGrams, capacitySlots, ...(equipment && { equipment }) }, this.shipRevision) })) }) }
    // A test can put the character outdoors by taking the Scout away.
    if (this.scout?.owned && this.scout.posture === 'seated' && this.scout.scanner) {
      const { bodies, powered } = this.scout.scanner
      Object.assign(self, { scanner: { bodies, powered, chart: { bodies: this.chart.bodies.revision, routes: this.chart.routes.revision } } })
    }
    const message = decodeGameplayMessage(encodeGameplayMessage({ version: gameplayVersion, kind: 'snapshot', tick: String(this.clock.tick), epochS: this.clock.epochS, catalogRevision: 'sample', entities: [], self }))
    this.self = message.kind === 'snapshot' ? message.self : undefined
    this.#notify()
  }

  #notify() { for (const listener of this.#listeners) listener() }

  #ship(): ShipView {
    const { machines: { power, fuel, fabricator, bench, modules, pod, locker } } = this.goods
    const machine = (job: { id: number; recipeId: string; remainingTicks: number; powerPaused: boolean } | null, ticks: number, output: MachineView['output'] | null): MachineView => ({
      ...(job && { job: { id: job.id, recipeId: job.recipeId, progress: 1 - job.remainingTicks / ticks, paused: job.powerPaused } }), ...(output && { output }) })
    return { id: shipId, revision: String(this.shipRevision), stock: this.#stock(), chargeJ: Math.floor(validatePowerLedger(power) / 60), capacityJ: power.capacityQ / 60,
      fuel: fuel.queue.map(slot => slot && { itemId: slot.itemId,
        remaining: 1 - Number(slot.generatedJ60) / (60 * scoutFuelCatalog(fuel.catalogVersion).get(slot.itemId).yieldJoules) }),
      fabricator: machine(fabricator.job, FABRICATOR_TICKS, fabricator.tray && { jobId: fabricator.tray.jobId, recipeId: fabricator.tray.itemId }),
      bench: machine(bench.job, bench.job ? gearJobTicks(bench.job) : 1, bench.tray && { jobId: bench.tray.jobId, recipeId: bench.tray.recipeId }),
      modules: { core: moduleView(modules, 'core'), thruster: moduleView(modules, 'thruster'), storage: upgradeView(modules, 'storage'), pod: podView(pod!) }, docking: this.docking, stabilizers: this.stabilizers, ...(this.autopilot && { autopilot: this.autopilot }),
      ...(locker && { locker: { items: locker.items, progress: locker.completedTicks / UTILITY_LOCKER.ticks } }) }
  }

  #stock() {
    const { machines, stores } = this.goods, stock: Record<string, number> = {}
    for (const [id, { items = {} }] of Object.entries(stores)) if (storeUsable(machines, id, shipId)) {
      for (const [itemId, count] of Object.entries(items)) stock[itemId] = (stock[itemId] ?? 0) + count
    }
    return stock
  }

  #settle(intent: PlayerIntent, operationId: string): Answer {
    const before = this.goods, tool = this.toolUpgrades
    try {
      const told = !('carriedRevision' in intent) && this.told.shift()
      if (told) return { status: 'accepted', result: told }
      const answer = this.#trade(intent) ?? this.#fly(intent) ?? this.#flyFreely(intent, operationId) ?? this.#stabilize(intent) ?? this.#write(intent)
      if (answer) return answer
      if (!('carriedRevision' in intent) || intent.carriedRevision !== String(this.carriedRevision) || this.fatigue === 0 && intent.kind !== 'eat') return { status: 'rejected' }
      const shipSide = 'shipRevision' in intent ? intent.shipRevision : 'storedRevision' in intent ? intent.storedRevision : undefined
      if (shipSide !== undefined && shipSide !== String(this.shipRevision)) return { status: 'rejected' }
      this.goods = this.#change(intent)
      resourceInventoryUsage(this.goods.inventory, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
      this.carriedRevision++
      if (shipSide !== undefined) this.shipRevision++
      return { status: 'accepted', result: { kind: intent.kind, carriedRevision: String(this.carriedRevision) } }
    } catch {
      this.goods = before
      this.toolUpgrades = tool
      return { status: 'rejected' }
    }
  }

  /** The other character answers only when a test says so. */
  #trade(intent: PlayerIntent): Answer | undefined {
    if (!intent.kind.endsWith('-trade')) return
    const { trade } = this.trading, changed = (next: NonNullable<OwnState['trade']>): Answer => {
      this.trading = { trade: next }
      return { status: 'accepted', result: { kind: 'trade-changed', tradeId: next.tradeId, tradeRevision: next.revision } }
    }
    if (intent.kind === 'invite-trade') {
      if (trade || !this.partners.some(({ id }) => id === intent.characterId)) return { status: 'rejected' }
      const nothing = { items: {}, confirmed: false, overfull: false }
      return changed({ tradeId: 'trade:1', revision: '0', characterId: intent.characterId, state: 'inviting', own: nothing, other: nothing })
    }
    if (!('tradeId' in intent) || trade?.tradeId !== intent.tradeId) return { status: 'rejected' }
    if (intent.kind === 'cancel-trade') {
      this.trading = { tradeEnd: { tradeId: trade.tradeId, outcome: 'ended' } }
      return { status: 'accepted', result: { kind: 'trade-ended', tradeId: trade.tradeId } }
    }
    if (intent.kind === 'accept-trade') return changed({ ...trade, state: 'open', revision: String(Number(trade.revision) + 1) })
    if (intent.tradeRevision !== trade.revision) return { status: 'rejected' }
    if (intent.kind === 'offer-trade') return changed(this.terms(intent, undefined))
    if (!trade.other.confirmed) return changed({ ...trade, own: { ...trade.own, confirmed: true } })
    const gear = (side: TradeSideView) => (side.gear ?? []).filter(({ location }) => location.kind === 'inventory').map(({ id }) => id)
    const [mine, theirs] = exchange([this.goods.inventory, this.theirs], [{ items: trade.own.items, gear: gear(trade.own) }, { items: trade.other.items, gear: gear(trade.other) }])
    this.goods = { ...this.goods, inventory: mine }
    this.theirs = theirs
    this.carriedRevision++
    this.trading = { tradeEnd: { tradeId: trade.tradeId, outcome: 'completed' } }
    return { status: 'accepted', result: { kind: 'traded', tradeId: trade.tradeId, carriedRevision: String(this.carriedRevision) } }
  }

  /** The open trade with another offer of one side. */
  terms(own: { readonly items: Readonly<Record<string, number>>; readonly gear: readonly string[] } | undefined, other: { readonly items: Readonly<Record<string, number>>; readonly gear: readonly string[] } | undefined) {
    const trade = this.trading.trade!, loads = [this.goods.inventory, this.theirs] as const
    const offers = [trade.own, trade.other].map((side, index) => [own, other][index] ??
      { items: side.items, gear: (side.gear ?? []).filter(({ location }) => location.kind === 'inventory').map(({ id }) => id) }) as [NonNullable<typeof own>, NonNullable<typeof own>]
    const after = exchange(loads, offers)
    const side = (index: 0 | 1): TradeSideView => {
      const { items, gear } = offers[index], pieces = ((loads[index].equipment?.instances ?? []) as readonly GearView[]).filter(({ id, location }) => gear.includes(id) || location.kind === 'installed' && gear.includes(location.suitId))
      return { items, ...(pieces.length && { gear: pieces }), confirmed: false, overfull: overfull(after[index]) }
    }
    return { ...trade, state: 'open' as const, revision: String(Number(trade.revision) + 1), own: side(0), other: side(1) }
  }

  /** Units have no energy or wear here. Only their places change. */
  #stabilize(intent: PlayerIntent): Answer | undefined {
    const { stabilizers } = this, { beside } = stabilizers
    if (intent.kind === 'interact' && intent.action.includes('stabilizers')) {
      const program = intent.action.replace('stabilizers-', '')
      if (intent.action === 'allow-stabilizers' || intent.action === 'refuse-stabilizers') this.stabilizers = { ...stabilizers, allowed: intent.action === 'allow-stabilizers' }
      else if (!beside?.allowed) return { status: 'rejected' }
      else {
        const { program: _, ...idle } = beside
        this.stabilizers = { ...stabilizers, beside: { ...idle, ...(program !== 'idle' && { program: program as StabilizerProgram }) } }
      }
      return { status: 'accepted' }
    }
    if (intent.kind !== 'send-stabilizer' && intent.kind !== 'take-stabilizer') return
    const { gearId } = intent, unit = [...stabilizers.stored, ...stabilizers.hull, ...beside?.hull ?? []].find(({ id }) => id === gearId)
    if (!unit || intent.shipRevision !== String(this.shipRevision)) return { status: 'rejected' }
    const others = <T extends { readonly id: string }>(units: readonly T[]) => units.filter(({ id }) => id !== gearId), { id, remaining } = unit
    this.stabilizers = intent.kind === 'take-stabilizer'
      ? { ...stabilizers, stored: [...stabilizers.stored, { id, remaining }], hull: others(stabilizers.hull), ...(beside && { beside: { ...beside, hull: others(beside.hull) } }) }
      : { ...stabilizers, stored: others(stabilizers.stored), beside: { ...beside!, hull: [...beside!.hull, { id, remaining, mount: intent.mount, own: true }] } }
    this.shipRevision++
    return { status: 'accepted', result: { kind: intent.kind, shipRevision: String(this.shipRevision) } }
  }

  /** Core quotes flights with its own flight rules. These numbers only have the right shape. */
  #fly(intent: PlayerIntent): Answer | undefined {
    const { scout } = this, answer = (result: Answer['result']): Answer => ({ status: 'accepted', ...(result && { result }) })
    if (intent.kind === 'interact' && (intent.action === 'sit' || intent.action === 'stand')) {
      this.scout = { ...scout, posture: intent.action === 'sit' ? 'seated' : 'standing' }
      return answer(intent.action === 'sit' ? { kind: 'seated', shipId } : undefined)
    }
    if (intent.kind === 'interact' && (intent.action === 'allow-docking' || intent.action === 'refuse-docking')) {
      if (!scout.owned || scout.posture !== 'seated') return { status: 'rejected' }
      this.docking = intent.action === 'allow-docking' ? 'allowed' : 'refused'
      return answer(undefined)
    }
    if (intent.kind !== 'forecast-flight' && intent.kind !== 'start-flight' && intent.kind !== 'cancel-flight') return
    if (!scout.owned || scout.posture !== 'seated' || !scout.closed) return { status: 'rejected' }
    if (intent.kind !== 'forecast-flight' && intent.shipRevision !== String(this.shipRevision)) return { status: 'rejected' }
    const quote = { seconds: 552, energyJ: 6e9, reserveJ: 7.5e9, thrusterWear: 30 }
    const site = intent.kind === 'cancel-flight' ? undefined : intent.site
    if (intent.kind === 'forecast-flight' && this.siteRefusal && site) return answer({ kind: 'site-refused', reason: this.siteRefusal, site })
    const targetId = intent.kind === 'cancel-flight' ? undefined : intent.targetId
    if (intent.kind === 'forecast-flight' && this.meetingRefusal && ['meeting', 'docking'].includes(intent.program)) return answer({ kind: 'meeting-refused', reason: this.meetingRefusal, ...(targetId && { targetId }) })
    if (intent.kind === 'forecast-flight') return answer({ kind: 'flight-forecast', program: intent.program, ...(site && { site }), ...(targetId && { targetId }), ...quote, freeJ: Math.floor(this.goods.machines.power.freeQ / 60) })
    this.shipRevision++
    if (intent.kind === 'cancel-flight' && this.autopilot?.active) {
      this.endFree('cancelled')
      return answer({ kind: 'flight-cancelled', shipRevision: String(this.shipRevision) })
    }
    const positionM = [0, 2_742_285, 0] as const
    this.scout = { ...scout, positionM, flight: { status: intent.kind === 'cancel-flight' ? 'orbit' : intent.program, altitudeM: 1200, speedMps: 90, positionM, velocityMps: [90, 0, 0], heading: [0, 1, 0] } }
    return answer({ kind: intent.kind === 'cancel-flight' ? 'flight-cancelled' : 'flight-started', shipRevision: String(this.shipRevision) })
  }

  /** The programs run no time here. A test says when one ends. */
  #flyFreely(intent: PlayerIntent, id: string): Answer | undefined {
    if (!['forecast-free', 'start-free', 'queue-free', 'drop-queued', 'resume-queue'].includes(intent.kind)) return
    const { scout, clock, autopilot = { revision: '0', queue: [], outcomes: [] } } = this, { flight } = scout
    if (!scout.owned || scout.posture !== 'seated' || !scout.closed || 'queueRevision' in intent && intent.queueRevision !== autopilot.revision) return { status: 'rejected' }
    const queued = (queue: typeof autopilot.queue): Answer => {
      const { held, ...rest } = autopilot, revision = String(Number(autopilot.revision) + 1)
      this.autopilot = { ...rest, revision, queue, ...(held && queue.length && intent.kind !== 'resume-queue' && { held }) }
      return { status: 'accepted', result: { kind: intent.kind, queueRevision: revision, ...(intent.kind === 'queue-free' && { id }) } }
    }
    if (intent.kind === 'resume-queue') return autopilot.held ? queued(autopilot.queue) : { status: 'rejected' }
    if (intent.kind === 'drop-queued') return queued(intent.programId === undefined ? [] : autopilot.queue.filter(({ id }) => id !== intent.programId))
    if (intent.kind === 'queue-free') return queued([...autopilot.queue, { id, program: intent.program, ...(intent.start !== 'next' && { startTick: intent.start }) }])
    if (intent.kind !== 'forecast-free' && intent.kind !== 'start-free') return
    if (this.freeRefusal) return intent.kind === 'start-free' ? { status: 'rejected' } : { status: 'accepted', result: { kind: 'free-refused', ...this.freeRefusal } }
    const startTick = intent.kind === 'forecast-free' && intent.when && intent.when !== 'next' ? intent.when : String(clock.tick)
    const quote = { program: intent.program.kind, startTick, seconds: 45, energyJ: 4e8, reserveJ: 5e8, returnJ: 2e8, ended: 'done', freeJ: Math.floor(this.goods.machines.power.freeQ / 60), thrusterWear: 2 }
    if (intent.kind === 'forecast-free') return { status: 'accepted', result: { kind: 'free-forecast', ...quote, ...sampleWay(flight!.positionM, flight!.velocityMps) } }
    if (autopilot.active || intent.shipRevision !== String(this.shipRevision)) return { status: 'rejected' }
    this.shipRevision++
    this.autopilot = { ...autopilot, active: { id, program: intent.program, startTick, usedJ: 0 } }
    this.scout = { ...scout, flight: { ...flight!, status: intent.program.kind } }
    return { status: 'accepted', result: { kind: 'free-started', id, ...quote, shipRevision: String(this.shipRevision) } }
  }

  /** The running program ends, and what waits is held unless all went well. */
  endFree(why: FreeFlightEnd, left?: FreeFlightProgram) {
    const { active, held, ...autopilot } = this.autopilot!, { id, program, startTick } = active!
    this.autopilot = { ...autopilot, revision: String(Number(autopilot.revision) + 1), ...(autopilot.queue.length && why !== 'done' && { held: { reason: why } }),
      outcomes: [...autopilot.outcomes, { id, program: left ?? program, why, startTick, endTick: String(this.clock.tick), usedJ: 4e8 }] }
    this.scout = { ...this.scout, flight: { ...this.scout.flight!, status: 'drifting' } }
    this.publish()
  }

  #write(intent: PlayerIntent): Answer | undefined {
    if (intent.kind === 'record-mark') {
      if (!this.ground) return { status: 'rejected' }
      const landmark = this.ground.landmarks.find(({ id }) => id === intent.landmarkId)
      const mark = { ...describeMark(this.ground.placeId, landmark, intent.name, intent.note), position: this.ground.positionM }
      this.marks = { revision: this.marks.revision + 1, entries: recordMark(this.marks.entries, mark) }
      return { status: 'accepted', result: { kind: 'marked', mark, revision: String(this.marks.revision) } }
    }
    if (intent.kind === 'record-route') {
      const { bodies: { entries: known }, routes: { revision, entries } } = this.chart, { name, note, frameId, originId, destinationId } = intent
      const point = (id: string) => { const seen = known.find(body => body.id === id)?.observed; return seen && { bodyId: id, positionM: seen.positionM, observedAtTick: seen.lastTick } }
      const destination = point(destinationId), origin = originId === null ? { positionM: this.scout.positionM, observedAtTick: String(this.clock.tick) } : point(originId)
      if (!origin || !destination || intent.routesRevision !== revision) return { status: 'rejected' }
      const route: ObservedRoute = { id: `route:${entries.length + 1}`, name: name || 'Route', note, frameId, catalogRevision: 'sample', recordedAtTick: String(this.clock.tick), origin, destination }
      this.chart = { ...this.chart, routes: { revision: String(Number(revision) + 1), entries: [...entries, route] } }
      return { status: 'accepted', result: { kind: 'route-recorded', route, revision: this.chart.routes.revision } }
    }
    if (intent.kind !== 'rename-marker') return undefined
    const { entries, revision } = this.markers
    if (!entries.some(({ id, revision }) => id === intent.markerId && revision === intent.markerRevision)) return { status: 'rejected' }
    this.markers = { revision: revision + 1, entries: entries.map(marker => marker.id === intent.markerId
      ? { ...marker, name: intent.name.trim(), revision: String(Number(marker.revision) + 1) } : marker) }
    return { status: 'accepted', result: { kind: 'marker-renamed' } }
  }

  #change(intent: PlayerIntent): MachineGoods {
    const { goods } = this, { inventory, stores, machines } = goods
    const machine = (request: MachineRequest) => requestMachines(goods, request, shipId)
    switch (intent.kind) {
      case 'move-items':
      case 'move-gear': {
        const { containerId } = intent, store = stores[containerId]
        if (!this.inReach || !store || !storeUsable(machines, containerId, shipId)) throw Error('Storage is out of use')
        const stored: ResourceInventory = { items: store.items!, quantities: {}, capacityGrams: store.capacityGrams, capacitySlots: store.capacitySlots!, equipment: store.equipment }
        const [from, to] = intent.direction === 'store' ? [inventory, stored] : [stored, inventory]
        let moved: { from: ResourceInventory; to: ResourceInventory }
        if (intent.kind === 'move-gear') {
          const { gear, inventory: rest } = withdrawGear(from, intent.gearId)
          moved = { from: rest, to: depositGear(to, gear) }
          resourceInventoryUsage(moved.to, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
        } else moved = moveItems(from, to, intent.itemId, intent.count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
        const [carried, kept] = intent.direction === 'store' ? [moved.from, moved.to] : [moved.to, moved.from]
        return { ...goods, inventory: carried, stores: { ...stores, [containerId]: { ...store, items: kept.items, ...(kept.equipment && { equipment: kept.equipment }) } } }
      }
      case 'place-gear':
      case 'switch-suit': {
        const equipment = inventory.equipment!, from = equipment.instances.find(({ id }) => id === intent.gearId)!.location
        return { ...goods, inventory: { ...inventory, equipment: applyGearCommand(equipment, intent.kind === 'place-gear'
          ? { kind: 'move', id: intent.gearId, from, to: intent.to }
          : { kind: 'switch', id: intent.gearId, from, equippedId: intent.wornId, unequipTo: { kind: 'inventory' } }) } }
      }
      case 'eat': {
        const load = removeCountItem(inventory, intent.itemId, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
        this.hunger = Math.min(1, this.hunger + .4)
        return { ...goods, inventory: load }
      }
      case 'deploy-marker': {
        const { ground, markers } = this, id = 'marker:' + intent.placeId
        if (!ground || ground.placeId !== intent.placeId || markers.entries.some(marker => marker.id === id)) throw Error('Not here')
        const load = removeCountItem(inventory, MARKER_KIT_ID, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
        this.markers = { revision: markers.revision + 1, entries: [...markers.entries, { id, revision: '0', name: intent.name, position: ground.positionM }] }
        return { ...goods, inventory: load }
      }
      case 'upgrade-tool': {
        const recipe = nextToolUpgrade(this.toolUpgrades)
        if (recipe?.id !== intent.recipeId) throw Error('Tool upgrade is unavailable')
        this.toolUpgrades = [...this.toolUpgrades, recipe.id]
        return { ...goods, inventory: Object.entries(recipe.ingredients).reduce((load, [id, count]) =>
          removeCountItem(load, id, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), inventory) }
      }
      case 'take-loot': {
        const found = this.loot.find(({ id }) => id === intent.lootId), left = (found?.items[intent.itemId] ?? 0) - intent.count
        if (found?.revision !== intent.lootRevision || left < 0) throw Error('Loot changed')
        const { [intent.itemId]: _, ...rest } = found.items, items = left ? { ...rest, [intent.itemId]: left } : rest
        const taken = addCountItem(inventory, intent.itemId, intent.count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
        this.loot = this.loot.flatMap(entry => entry !== found ? [entry] : Object.keys(items).length || entry.gear
          ? [{ ...entry, items, revision: String(Number(entry.revision) + 1), grams: entry.grams - intent.count * WHOLE_ITEM_CATALOG[intent.itemId]!.gramsPerItem }] : [])
        return { ...goods, inventory: taken }
      }
      case 'drop-items':
      case 'drop-gear': {
        const { gear, inventory: load } = intent.kind === 'drop-gear' ? withdrawGear(inventory, intent.gearId)
          : { gear: [], inventory: removeCountItem(inventory, intent.itemId, intent.count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) }
        const [before, after] = [inventory, load].map(side => resourceInventoryUsage(side, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG).grams)
        this.loot = [...this.loot, { id: 'loot:' + (this.loot.length + 1), revision: '0', grade: 'common', expiresAtTick: String(this.clock.tick + 86_400 * 60), items: intent.kind === 'drop-gear' ? {} : { [intent.itemId]: intent.count },
          grams: before! - after!, ...(gear.length && { gear: gear as readonly GearView[] }) }]
        return { ...goods, inventory: load }
      }
      case 'plan-locker':
      case 'cancel-locker': return machine({ kind: intent.kind })
      case 'supply-locker': return machine({ kind: 'supply-locker', itemId: intent.itemId, count: intent.count })
      case 'load-fuel': return machine({ kind: 'load', slot: intent.slot, itemId: intent.itemId })
      case 'take-fuel': return machine({ kind: 'take', slot: intent.slot })
      case 'start-job': return machine({ kind: 'start', machine: intent.machine, recipeId: intent.recipeId })
      case 'claim-output': return machine({ kind: 'claim', machine: intent.machine, jobId: intent.jobId })
      case 'repair-suit': return machine({ kind: 'repair', gearId: intent.gearId, amount: intent.amount })
      case 'repair-module': return machine({ kind: 'repair-module', module: intent.module, minerals: intent.minerals })
      case 'upgrade-module': return machine({ kind: 'upgrade-module', module: intent.module, property: intent.property, level: intent.level })
      default: throw Error('Not a panel request')
    }
  }
}
