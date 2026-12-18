import { equipmentMass, type EquipmentState } from './equipment.ts'
/** All resource and inventory mass is expressed in integer grams, never volume. */
export interface ResourceDefinition { readonly name?: string }
export type ResourceCatalog = Readonly<Record<string, ResourceDefinition>>
export interface CountItemDefinition { readonly name?: string; readonly gramsPerItem: number; readonly stackSize: number }
export type CountItemCatalog = Readonly<Record<string, CountItemDefinition>>
export interface ResourceInventory {
  /** Domain-owned persistent instances; equipped/stored gear does not consume carry capacity. */
  readonly equipment?: EquipmentState
  readonly capacityGrams: number
  readonly capacitySlots: number
  /** One slot per resource type; its quantity is integer grams. */
  readonly quantities: Readonly<Record<string, number>>
  /** Counts use as many slots as ceil(count / item stack size). */
  readonly items: Readonly<Record<string, number>>
}
export interface ResourceSource { readonly id: string; readonly resourceId: string; readonly remainingGrams: number; readonly remainingCount?: never }
export interface CountedSource {
  readonly id: string
  readonly resourceId: string
  readonly remainingCount: number
  readonly remainingGrams?: never
}
export type ResourceDeposit = ResourceSource | CountedSource

export function sourceMass(source: ResourceDeposit, catalog: CountItemCatalog): number {
  if (source.remainingCount === undefined) {
    integer(source.remainingGrams, 'remainingGrams', 0)
    return source.remainingGrams
  }
  integer(source.remainingCount, 'remainingCount', 0)
  return multiply(source.remainingCount, countItemDefinition(catalog, source.resourceId).gramsPerItem)
}
export interface GatherResult {
  readonly inventory: ResourceInventory
  readonly source: ResourceSource
  readonly collectedGrams: number
}
export const STARTING_CAPACITY_KG = 10
export const STARTING_CAPACITY_SLOTS = 12

function integer(value: number, name: string, min: number): void {
  if (!Number.isSafeInteger(value) || value < min) throw new RangeError(name + ' must be a safe integer >= ' + min)
}
function resource(catalog: ResourceCatalog, id: string): void {
  if (!id || !Object.hasOwn(catalog, id) || !catalog[id]) throw new RangeError('Unknown resource: ' + id)
}
export function countItemDefinition(catalog: CountItemCatalog, id: string): CountItemDefinition {
  if (!id || !Object.hasOwn(catalog, id) || !catalog[id]) throw new RangeError('Unknown item: ' + id)
  const value = catalog[id]!
  if (Object.hasOwn(value, 'classification')) throw new RangeError('Classified item cannot be counted: ' + id)
  integer(value.gramsPerItem, 'gramsPerItem', 1)
  integer(value.stackSize, 'stackSize', 1)
  return value
}
/** Validate every registration, including unused types; snapshot trusted authored metadata. */
export function registerCountItems(catalog: CountItemCatalog): CountItemCatalog {
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) throw new RangeError('Invalid item catalog')
  const entries = Object.entries(catalog).map(([id, meta]) => {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || Object.keys(meta).some(key => !['name', 'gramsPerItem', 'stackSize'].includes(key))) throw new RangeError('Invalid item definition')
    countItemDefinition(catalog, id)
    if (meta.name !== undefined && (typeof meta.name !== 'string' || !meta.name.trim())) throw new RangeError('Invalid item name')
    return [id, Object.freeze({ ...meta })] as const
  })
  return Object.freeze(Object.fromEntries(entries))
}
function add(a: number, b: number): number {
  const n = a + b
  integer(n, 'total', 0)
  return n
}
function multiply(a: number, b: number): number {
  const n = a * b
  integer(n, 'product', 0)
  return n
}
/** Machine/UI boundary: player materials are held as whole counts in R1. */
export function carriedMaterialGrams(inv: ResourceInventory, id: string, items: CountItemCatalog): number {
  return items[id] ? multiply(inv.items[id] ?? 0, items[id]!.gramsPerItem) : inv.quantities[id] ?? 0
}
export function wholeMaterialCount(grams: number, meta: CountItemDefinition): number {
  integer(grams, 'grams', 1)
  integer(grams / meta.gramsPerItem, 'whole item count', 1)
  return grams / meta.gramsPerItem
}

export function startingResourceInventory(): ResourceInventory {
  return { capacityGrams: STARTING_CAPACITY_KG * 1000, capacitySlots: STARTING_CAPACITY_SLOTS, quantities: {}, items: {} }
}
export function resourceInventoryUsage(
  inv: ResourceInventory, resources: ResourceCatalog, items: CountItemCatalog = {},
): { readonly grams: number; readonly slots: number } {
  integer(inv.capacityGrams, 'capacityGrams', 1)
  integer(inv.capacitySlots, 'capacitySlots', 1)
  const gear = inv.equipment ? equipmentMass(inv.equipment) : null
  let grams = gear?.carriedGrams ?? 0, slots = gear?.carriedSlots ?? 0
  for (const [id, quantity] of Object.entries(inv.quantities)) {
    resource(resources, id)
    integer(quantity, 'quantityGrams', 1)
    grams = add(grams, quantity)
    slots = add(slots, 1)
  }
  for (const [id, count] of Object.entries(inv.items)) {
    integer(count, 'itemCount', 1)
    const meta = countItemDefinition(items, id)
    grams = add(grams, multiply(count, meta.gramsPerItem))
    slots = add(slots, Math.ceil(count / meta.stackSize))
  }
  if (grams > inv.capacityGrams || slots > inv.capacitySlots) throw new RangeError('Inventory exceeds its capacity')
  return { grams, slots }
}
/** Debits exactly the credited grams; no source depletion on rejected/partial requests beyond credit. */
export function gatherResource(
  inv: ResourceInventory, source: ResourceSource, requestedGrams: number,
  resources: ResourceCatalog, items: CountItemCatalog = {},
): GatherResult {
  if (!source.id) throw new RangeError('Missing source id')
  integer(source.remainingGrams, 'remainingGrams', 0)
  integer(requestedGrams, 'requestedGrams', 0)
  resource(resources, source.resourceId)
  const used = resourceInventoryUsage(inv, resources, items)
  const hasSlot = !!inv.quantities[source.resourceId] || used.slots < inv.capacitySlots
  const collectedGrams = hasSlot ? Math.min(requestedGrams, source.remainingGrams, inv.capacityGrams - used.grams) : 0
  if (!collectedGrams) return { inventory: inv, source, collectedGrams }
  return {
    inventory: { ...inv, quantities: { ...inv.quantities, [source.resourceId]: add(inv.quantities[source.resourceId] ?? 0, collectedGrams) } },
    source: { ...source, remainingGrams: source.remainingGrams - collectedGrams },
    collectedGrams,
  }
}
export function removeResource(inv: ResourceInventory, id: string, grams: number, resources: ResourceCatalog, items: CountItemCatalog = {}): ResourceInventory {
  integer(grams, 'grams', 1)
  resource(resources, id)
  resourceInventoryUsage(inv, resources, items)
  const existing = inv.quantities[id] ?? 0
  if (grams > existing) throw new RangeError('Insufficient resources')
  const quantities = { ...inv.quantities }
  if (grams === existing) delete quantities[id]
  else quantities[id] = existing - grams
  return { ...inv, quantities }
}
/** Count-based items have their own stack limit but share the same inventory mass budget. */
export function addCountItem(inv: ResourceInventory, id: string, count: number, resources: ResourceCatalog, items: CountItemCatalog): ResourceInventory {
  integer(count, 'count', 1)
  countItemDefinition(items, id)
  resourceInventoryUsage(inv, resources, items)
  const next = { ...inv, items: { ...inv.items, [id]: add(inv.items[id] ?? 0, count) } }
  resourceInventoryUsage(next, resources, items)
  return next
}
export function removeCountItem(inv: ResourceInventory, id: string, count: number, resources: ResourceCatalog, items: CountItemCatalog): ResourceInventory {
  integer(count, 'count', 1)
  countItemDefinition(items, id)
  resourceInventoryUsage(inv, resources, items)
  const current = inv.items[id] ?? 0
  if (count > current) throw new RangeError('Insufficient items')
  const after = { ...inv.items }
  if (count === current) delete after[id]
  else after[id] = current - count
  return { ...inv, items: after }
}
export function increaseResourceInventoryCapacity(
  inv: ResourceInventory, capacityGrams: number, capacitySlots: number,
  resources: ResourceCatalog, items: CountItemCatalog = {},
): ResourceInventory {
  resourceInventoryUsage(inv, resources, items)
  integer(capacityGrams, 'capacityGrams', 1)
  integer(capacitySlots, 'capacitySlots', 1)
  if (capacityGrams < inv.capacityGrams || capacitySlots < inv.capacitySlots) throw new RangeError('Upgrade cannot reduce either capacity')
  return { ...inv, capacityGrams, capacitySlots }
}

/** Exact raw credit: reject weight/slot overfill before returning any next state. */
export function addResource(inv: ResourceInventory, id: string, grams: number, resources: ResourceCatalog, items: CountItemCatalog = {}): ResourceInventory {
  integer(grams, 'grams', 1)
  resource(resources, id)
  resourceInventoryUsage(inv, resources, items)
  const next = { ...inv, quantities: { ...inv.quantities, [id]: add(inv.quantities[id] ?? 0, grams) } }
  resourceInventoryUsage(next, resources, items)
  return next
}
