import type { CoreFuelQueue } from './coreFuelQueue.ts'
import { countedFuelGrams, scoutFuelCatalog } from './scoutCountedFuel.ts'
import { validateCoreFuelQueue } from './coreFuelQueue.ts'
import { ingredientGrams, validateToolUpgrades, type CountedMaintenance, type Ingredients } from './countedMaintenance.ts'
import { validateBench, validateBenchGear, repairGrams, repairIngredients, benchReserved, benchMaterialGrams, BENCH_INPUT_ID, type BenchState } from './gearBench.ts'
import { equipmentMass, GEAR_DEFINITIONS, scoutStoredGear } from './equipment.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from './scoutResourceContainer.ts'
import type { FieldMark } from './exploration.ts'
import { validateFabricator, FABRICATOR_INPUT_ID, FABRICATOR_GRAMS, MARKER_KIT_ID, type FabricatorState } from './scoutFabricator.ts'
import { addResource, removeResource, addCountItem, removeCountItem, wholeMaterialCount, resourceInventoryUsage, sourceMass, type CountItemCatalog, type ResourceCatalog, type ResourceInventory, type ResourceDeposit } from './resourceInventory.ts'

/** Trusted declarations come from future ship composition, never saved bytes. */
export interface ResourceStoreDefinition {
  readonly shipId: string
  readonly capacityGrams: number
  readonly capacitySlots?: number
  /** Trusted recipe on the placed placeholder, separate from the saved contributions. */
  readonly constructionRequirements?: Readonly<Record<string, number>>
}
export type ResourceStoreCatalog = Readonly<Record<string, ResourceStoreDefinition>>
export interface ResourceStore extends Omit<ResourceStoreDefinition, 'constructionRequirements'> {
  readonly id: string
  readonly quantities: Readonly<Record<string, number>>
  readonly items?: Readonly<Record<string, number>>
}
export interface ResourceLedger {
  readonly coreFuel?: CoreFuelQueue
  readonly deployedMarkers?: readonly FieldMark[]
  readonly bench?: BenchState
  readonly fabricator?: FabricatorState
  readonly toolUpgrades?: readonly string[]
  /** Raw grams irreversibly transformed to Core energy; never physical payload. */
  readonly convertedGrams?: Readonly<Record<string, number>>
  readonly revision: number
  readonly inventory: ResourceInventory
  readonly sources: Readonly<Record<string, ResourceDeposit>>
  readonly stores: Readonly<Record<string, ResourceStore>>
}
export type ResourceEndpoint = { readonly kind: 'player' } | { readonly kind: 'source' | 'store'; readonly id: string }
export interface ResourceTransfer {
  readonly revision: number
  readonly from: ResourceEndpoint
  readonly to: ResourceEndpoint
  readonly resourceId: string
  readonly grams: number
}
function integer(n: number, minimum = 0): number {
  if (!Number.isSafeInteger(n) || n < minimum) throw new RangeError('Invalid ledger integer')
  return n
}
function sum(a: number, b: number): number { return integer(a + b) }
function record(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RangeError('Invalid ledger record')
}
function fields(value: object, names: readonly string[]): void {
  if (Object.keys(value).some(key => !names.includes(key))) throw new RangeError('Unknown ledger metadata')
}
function sameKeys(actual: object, expected: object): void {
  record(actual)
  if (Object.keys(actual).length !== Object.keys(expected).length || Object.keys(actual).some(id => !Object.hasOwn(expected, id))) throw new RangeError('Unknown or missing ledger ID')
}
export function emptyResourceStores(definitions: ResourceStoreCatalog): Record<string, ResourceStore> {
  return Object.fromEntries(Object.entries(definitions).map(([id, { shipId, capacityGrams, capacitySlots }]) => [id, { id, shipId, capacityGrams, quantities: {}, ...(capacitySlots === undefined ? {} : { capacitySlots, items: {} }) }]))
}
/** Raw-only stores have a declared gram cap, no invented slot or volume limit. */
export function resourceStoreMass(store: ResourceStore, resources: ResourceCatalog, items: CountItemCatalog = {}, equipment?: ResourceInventory['equipment']): number {
  if (store.capacitySlots !== undefined) {
    fields(store, ['id', 'shipId', 'capacityGrams', 'capacitySlots', 'quantities', 'items'])
    record(store.items); record(store.quantities)
    if (Object.keys(store.quantities).length) throw Error('General storage accepts whole items only')
    // Stored gear keeps its existing instance ownership. Its capacity is shared
    // with stock, and attached module mass follows its parent suit.
    const gear = scoutStoredGear(store.id === SCOUT_RESOURCE_CONTAINER_ID ? equipment : undefined)
    const used = resourceInventoryUsage({ capacityGrams: store.capacityGrams, capacitySlots: store.capacitySlots, quantities: {}, items: store.items as Record<string, number> }, resources, items)
    if (sum(used.grams, gear.grams) > store.capacityGrams || sum(used.slots, gear.slots) > store.capacitySlots) throw Error('Scout Storage exceeds capacity')
    return used.grams
  }
  record(store); record(store.quantities)
  fields(store, ['id', 'shipId', 'capacityGrams', 'quantities'])
  integer(store.capacityGrams, 1)
  let grams = 0
  for (const [id, quantity] of Object.entries(store.quantities)) {
    if (!Object.hasOwn(resources, id) || !resources[id]) throw new RangeError('Unknown resource')
    grams = sum(grams, integer(quantity, 1))
  }
  if (grams > store.capacityGrams) throw new RangeError('Store exceeds capacity')
  return grams
}
/** Returns the exact quantities the player still needs to hand to the placeholder. */
export function outstandingConstruction(store: ResourceStore, definition: ResourceStoreDefinition, resources: ResourceCatalog, items: CountItemCatalog): Readonly<Record<string, number>> {
  const requirements = definition.constructionRequirements
  if (!requirements || !Object.keys(requirements).length || !store.items || store.capacitySlots === undefined || store.id === SCOUT_RESOURCE_CONTAINER_ID) {
    throw Error('Invalid construction placeholder')
  }
  resourceInventoryUsage({ capacityGrams: store.capacityGrams, capacitySlots: store.capacitySlots, quantities: {}, items: requirements }, resources, items)
  const outstanding: Record<string, number> = {}
  for (const [id, count] of Object.entries(requirements)) {
    const stillNeeded = count - (store.items[id] ?? 0)
    if (stillNeeded > 0) outstanding[id] = stillNeeded
    else if (stillNeeded < 0) throw Error('Contribution exceeds construction requirement')
  }
  if (Object.keys(store.items).some(id => !Object.hasOwn(requirements, id))) throw Error('Unexpected material in construction placeholder')
  return outstanding
}
/** Validate the entire graph, including material identity and exact initial mass. */
export function validateResourceLedger(
  ledger: ResourceLedger, sources: Readonly<Record<string, ResourceDeposit>>, stores: ResourceStoreCatalog,
  resources: ResourceCatalog, items: CountItemCatalog = {}, maintenance: CountedMaintenance = {},
): void {
  integer(ledger.revision)
  if (stores[SCOUT_RESOURCE_CONTAINER_ID]?.capacitySlots !== undefined && !ledger.inventory.equipment?.sharedStorage) {
    throw Error('Invalid shared equipment storage policy')
  }
  resourceInventoryUsage(ledger.inventory, resources, items)
  sameKeys(ledger.sources, sources); sameKeys(ledger.stores, stores)
  const totals = new Map<string, number>(), initial = new Map<string, number>()
  const credit = (map: Map<string, number>, id: string, grams: number) => map.set(id, sum(map.get(id) ?? 0, grams))
  const ids = new Set(['player'])
  for (const [id, expected] of Object.entries(sources)) {
    if (!id || ids.has(id) || expected.id !== id || !Object.hasOwn(resources, expected.resourceId)) throw new RangeError('Invalid source identity')
    ids.add(id)
    const actual = ledger.sources[id]!
    record(actual)
    if (actual.id !== id || actual.resourceId !== expected.resourceId) throw new RangeError('Changed source material identity')
    const counted = expected.remainingCount !== undefined
    fields(actual, ['id', 'resourceId', counted ? 'remainingCount' : 'remainingGrams'])
    if (counted !== (actual.remainingCount !== undefined)) throw Error('Changed source quantity unit')
    const initialGrams = sourceMass(expected, items), remainingGrams = sourceMass(actual, items)
    if (remainingGrams > initialGrams) throw new RangeError('Source exceeds initial mass')
    credit(initial, expected.resourceId, initialGrams)
    credit(totals, actual.resourceId, remainingGrams)
  }
  for (const [id, expected] of Object.entries(stores)) {
    if (!id || ids.has(id) || !expected.shipId) throw new RangeError('Invalid store identity')
    ids.add(id); integer(expected.capacityGrams, 1)
    const actual = ledger.stores[id]!
    record(actual)
    if (actual.id !== id || actual.shipId !== expected.shipId || actual.capacityGrams !== expected.capacityGrams || actual.capacitySlots !== expected.capacitySlots) throw new RangeError('Changed store metadata')
    resourceStoreMass(actual, resources, items, ledger.inventory.equipment)
    if (expected.constructionRequirements) outstandingConstruction(actual, expected, resources, items)
    for (const [material, count] of Object.entries(actual.items ?? {})) if (Object.hasOwn(resources, material)) credit(totals, material, count * items[material]!.gramsPerItem)
    for (const [material, grams] of Object.entries(actual.quantities)) credit(totals, material, grams)
  }
  for (const [id, grams] of Object.entries(ledger.inventory.quantities)) {
    if (items[id]) throw Error('Whole materials cannot also be held as raw inventory')
    credit(totals, id, grams)
  }
  for (const [id, count] of Object.entries(ledger.inventory.items)) if (Object.hasOwn(resources, id)) credit(totals, id, count * items[id]!.gramsPerItem)
  if (ledger.coreFuel) {
    validateCoreFuelQueue(scoutFuelCatalog(items), ledger.coreFuel)
    for (const fuel of ledger.coreFuel) if (fuel) credit(totals, fuel.itemId, items[fuel.itemId]!.gramsPerItem)
  }
  if (ledger.convertedGrams !== undefined) {
    record(ledger.convertedGrams)
    for (const [id, grams] of Object.entries(ledger.convertedGrams)) {
      if (!Object.hasOwn(resources, id)) throw new RangeError('Unknown converted resource')
      credit(totals, id, integer(grams, 1))
    }
  }
  let spentKits = 0
  const accountIngredients = (ingredients: Ingredients) => {
    for (const [id, count] of Object.entries(ingredients)) {
      const grams = ingredientGrams(id, count, items)
      if (Object.hasOwn(resources, id)) credit(totals, id, grams)
      if (id === MARKER_KIT_ID) spentKits = sum(spentKits, count)
    }
  }
  validateToolUpgrades(ledger.toolUpgrades ?? [], maintenance, items)
  for (const recipe of (maintenance.toolUpgrades ?? []).slice(0, ledger.toolUpgrades?.length ?? 0)) accountIngredients(recipe.ingredients)
  const bench = ledger.bench ? validateBench(ledger.bench, maintenance.repair) : undefined
  for (const repair of bench?.repairs ?? []) {
    if (repair.materialRecipeId) accountIngredients(repairIngredients(repair, maintenance.repair))
    else credit(totals, 'mineral', repairGrams(repair))
  }
  if (bench?.job?.repair?.materialRecipeId) accountIngredients(repairIngredients(bench.job.repair, maintenance.repair))
  if (ledger.fabricator !== undefined) {
    const f = validateFabricator(ledger.fabricator)
    credit(totals, 'mineral', (f.completed + (f.job ? 1 : 0)) * FABRICATOR_GRAMS)
    if (ledger.deployedMarkers !== undefined && (!Array.isArray(ledger.deployedMarkers) || ledger.deployedMarkers.length > 256)) throw Error('Invalid deployed marker receipts')
    if ((ledger.inventory.items[MARKER_KIT_ID] ?? 0) + Object.values(ledger.stores).reduce((n, store) => sum(n, store.items?.[MARKER_KIT_ID] ?? 0), 0) + (ledger.deployedMarkers?.length ?? 0) + spentKits !== f.claimed) throw Error('Fabricator item conservation failed')
    const input = ledger.stores[FABRICATOR_INPUT_ID]
    if (input && resourceStoreMass(input, resources) + (f.job?.reservedGrams ?? 0) > input.capacityGrams) throw Error('Fabricator reservation exceeds buffer')
  }
  if (bench) {
    const b=bench, input=ledger.stores[BENCH_INPUT_ID]
    const countedItems = input ? undefined : items
    const reserved=benchReserved(b, countedItems)
    validateBenchGear(b,ledger.inventory.equipment!)
    for (const [id, count] of Object.entries(b.completed)) {
      const material = benchMaterialGrams(id, countedItems)
      credit(totals, 'mineral', material.mineral * count)
      credit(totals, 'biomass', material.biomass * count)
    }
    if(reserved)for(const resource of ['mineral','biomass'] as const)credit(totals,resource,reserved[resource])
    if(input&&resourceStoreMass(input,resources)+(reserved?reserved.mineral+reserved.biomass:0)>input.capacityGrams)throw Error('Bench reservation exceeds buffer')
  }
  for (const id of new Set([...initial.keys(), ...totals.keys()])) {
    if ((totals.get(id) ?? 0) !== (initial.get(id) ?? 0)) throw new RangeError('Material conservation failed')
  }
}
/** Exact all-or-nothing transaction. No mutation, partial transfer or source refill. */
export function transferResource(
  ledger: ResourceLedger, request: ResourceTransfer, sources: Readonly<Record<string, ResourceDeposit>>,
  stores: ResourceStoreCatalog, resources: ResourceCatalog, items: CountItemCatalog = {}, maintenance: CountedMaintenance = {},
): ResourceLedger {
  validateResourceLedger(ledger, sources, stores, resources, items, maintenance)
  integer(request.grams, 1); integer(request.revision)
  if (request.revision !== ledger.revision) throw new RangeError('Stale ledger revision')
  if (!Object.hasOwn(resources, request.resourceId) && !Object.hasOwn(items, request.resourceId)) throw new RangeError('Unknown resource')
  const endpoint = (value: ResourceEndpoint): string => {
    if (value.kind === 'player') return 'player'
    if (value.kind === 'source' && Object.hasOwn(sources, value.id)) return value.id
    if (value.kind === 'store' && Object.hasOwn(stores, value.id)) return value.id
    throw new RangeError('Unknown endpoint ID')
  }
  const from = endpoint(request.from), to = endpoint(request.to)
  if (from === to || request.to.kind === 'source') throw new RangeError('Invalid transfer route')
  if (stores[from]?.constructionRequirements) throw Error('Construction contributions require the project refund operation')
  if (stores[to]?.constructionRequirements && request.from.kind !== 'player') throw Error('Contribute directly from carried inventory')
  const id = request.resourceId, grams = request.grams
  const meta = items[id]
  const count = meta ? wholeMaterialCount(grams, meta) : 0
  // Gram-based machine buffers accept whole player items at ingress. Only
  // intact quantities can return to player cargo; machine jobs stay unchanged.
  if (!Object.hasOwn(resources, id) && (request.from.kind === 'source' ||
    request.from.kind === 'store' && !stores[from]?.capacitySlots ||
    request.to.kind === 'store' && !stores[to]?.capacitySlots)) throw Error('Item needs general storage')
  const changeStore = (store: ResourceStore, direction: 1 | -1): ResourceStore => {
    const whole = store.capacitySlots !== undefined
    if (whole && !meta) throw Error('Unknown whole item')
    const contents = { ...(whole ? store.items : store.quantities) }
    const quantity = (contents[id] ?? 0) + direction * (whole ? count : grams)
    if (quantity < 0) throw Error('Insufficient store resources')
    if (quantity === 0) delete contents[id]
    else contents[id] = integer(quantity)
    return whole ? { ...store, items: contents } : { ...store, quantities: contents }
  }
  let inventory = ledger.inventory, nextStores = ledger.stores, nextSources = ledger.sources
  if (request.from.kind === 'player') inventory = meta
    ? removeCountItem(inventory, id, count, resources, items) : removeResource(inventory, id, grams, resources, items)
  else if (request.from.kind === 'store') nextStores = { ...nextStores, [from]: changeStore(nextStores[from]!, -1) }
  else {
    const origin = ledger.sources[from]!
    if (origin.resourceId !== id || grams > sourceMass(origin, items)) throw new RangeError('Insufficient or mismatched source material')
    const debited = origin.remainingCount === undefined
      ? { ...origin, remainingGrams: origin.remainingGrams - grams }
      : { ...origin, remainingCount: origin.remainingCount - count }
    nextSources = { ...nextSources, [from]: debited }
  }
  if (request.to.kind === 'player') inventory = meta
    ? addCountItem(inventory, id, count, resources, items) : addResource(inventory, id, grams, resources, items)
  else nextStores = { ...nextStores, [to]: changeStore(nextStores[to]!, 1) }
  const next = { ...ledger, revision: integer(ledger.revision + 1), inventory, stores: nextStores, sources: nextSources }
  validateResourceLedger(next, sources, stores, resources, items, maintenance)
  return next
}
/** Stores are flat raw inventories. Player cargo is never nested in a store. */
export function resourceLedgerMass(ledger: ResourceLedger, shipId: string, playerAboard: boolean, resources: ResourceCatalog, items: CountItemCatalog = {}, maintenance: CountedMaintenance = {}) {
  const playerGrams = resourceInventoryUsage(ledger.inventory, resources, items).grams
  const gear = ledger.inventory.equipment ? equipmentMass(ledger.inventory.equipment) : null
  let storeGrams = shipId === 'ship:scout' ? gear?.storedGrams ?? 0 : 0
  for (const store of Object.values(ledger.stores)) {
    const grams = resourceStoreMass(store, resources, items, ledger.inventory.equipment)
    if (store.shipId === shipId) storeGrams = sum(storeGrams, grams)
  }
  if (shipId === 'ship:scout' && ledger.fabricator) storeGrams = sum(storeGrams, (ledger.fabricator.job?.reservedGrams ?? 0) + (ledger.fabricator.tray ? FABRICATOR_GRAMS : 0))
  if(shipId === 'ship:scout' && ledger.bench) { const r=benchReserved(ledger.bench, ledger.stores[BENCH_INPUT_ID] ? undefined : items); storeGrams=sum(storeGrams,(r?r.mineral+r.biomass:0)+(ledger.bench.tray&&!ledger.bench.tray.repair?GEAR_DEFINITIONS[ledger.bench.tray.recipeId]!.grams:0)) }
  if (shipId === 'ship:scout' && ledger.coreFuel) storeGrams = sum(storeGrams, countedFuelGrams(items, ledger.coreFuel))
  const repair = ledger.bench?.job?.repair
  if (shipId === 'ship:scout' && repair?.materialRecipeId) {
    for (const [id, count] of Object.entries(repairIngredients(repair, maintenance.repair))) storeGrams = sum(storeGrams, ingredientGrams(id, count, items))
  }
  return { playerGrams, storeGrams, shipGrams: sum(storeGrams, playerAboard ? sum(playerGrams, gear?.equippedGrams ?? 0) : 0) }
}
