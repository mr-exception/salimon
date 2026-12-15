import type { CountedSource, CountItemCatalog, ResourceDeposit, ResourceSource } from './resourceInventory.ts'

/** The #1100 playtest pace, expressed per item independently of unit mass. */
const workPerItem = { mineral: 60 * 16, biomass: 30 * 16 }
const workPerLegacyInterval = 60 * 16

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
