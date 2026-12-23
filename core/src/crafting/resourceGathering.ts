import { addCountItem, removeCountItem, type CountedSource, type CountItemCatalog, type ResourceCatalog,
  type ResourceDeposit, type ResourceInventory, type ResourceSource } from './resourceInventory.ts'

/** The #1100 playtest pace, expressed per item independently of unit mass. */
export const BASE_MINING_WORK = 16
/** How far a standing character works a source, by the item it yields. */
export const GATHERING_REACH_M = { mineral: 2.3, biomass: 1.9 } as const
const workPerItem = { mineral: 60 * BASE_MINING_WORK, biomass: 30 * BASE_MINING_WORK }
const workPerLegacyInterval = 60 * BASE_MINING_WORK
// The sole tick can publish one completed cycle and its progress remainder.
export const MAX_MINING_WORK_PER_TICK = Math.min(...Object.values(workPerItem))

/** Start a fresh counted deposit from the existing provisional generation distribution. */
export function initialCountedSource(source: ResourceSource, catalog: CountItemCatalog): CountedSource {
  if (!Object.hasOwn(catalog, source.resourceId)) throw Error('Missing deposit item definition')
  const { id, resourceId } = source
  return { id, resourceId, remainingCount: Math.floor(source.remainingGrams / catalog[resourceId]!.gramsPerItem) }
}

export function extractionWork(source?: ResourceDeposit): number {
  if (source?.remainingCount === undefined) return workPerLegacyInterval
  if (!Object.hasOwn(workPerItem, source.resourceId)) throw Error('Missing gathering work definition')
  return workPerItem[source.resourceId as keyof typeof workPerItem]
}

/** Move one whole item from a source to an inventory. A source or inventory that cannot settle it throws. */
export function gatherItem(inventory: ResourceInventory, source: CountedSource, resources: ResourceCatalog, items: CountItemCatalog) {
  const { resourceId, remainingCount } = source
  if (!Number.isSafeInteger(remainingCount) || remainingCount < 1) throw Error('Source is depleted')
  return { inventory: addCountItem(inventory, resourceId, 1, resources, items), source: { ...source, remainingCount: remainingCount - 1 } }
}

/** Move whole items between two inventories, all or nothing. */
export function moveItems(from: ResourceInventory, to: ResourceInventory, itemId: string, count: number,
  resources: ResourceCatalog, items: CountItemCatalog) {
  return { from: removeCountItem(from, itemId, count, resources, items), to: addCountItem(to, itemId, count, resources, items) }
}
