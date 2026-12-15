import type { CountedSource, CountItemCatalog, ResourceDeposit, ResourceSource } from './resourceInventory.ts'

/** The #1100 playtest pace, expressed per item independently of unit mass. */
export const BASE_MINING_WORK = 16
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
