import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog.ts'
import type { CraftingStore } from '../crafting/craftingSources.ts'
import { addCountItem, removeCountItem, type ResourceInventory } from '../crafting/resourceInventory.ts'

/** The approved R1 locker for the Scout's one marked cabin mount. */
export const UTILITY_LOCKER = {
  definitionId: 'utility-locker:v1',
  ingredients: { mineral: 2, biomass: 1 },
  /** Assembly time after full supply. It needs no power. */
  ticks: 5 * 60,
  capacityGrams: 5000,
  capacitySlots: 2,
} as const
const { ingredients, ticks: assemblyTicks, capacityGrams, capacitySlots } = UTILITY_LOCKER

/** A locker from its empty plan to its use. The supplied materials stay in it for good once all of them are there. */
export interface UtilityLocker {
  readonly items: Readonly<Record<string, number>>
  readonly completedTicks: number
}

export const lockerStoreId = (shipId: string) => 'locker:' + shipId
export const lockerFunded = ({ items }: UtilityLocker) => Object.entries(ingredients).every(([id, count]) => items[id] === count)
export const lockerBuilt = (locker: UtilityLocker | undefined) => locker?.completedTicks === assemblyTicks

export const lockerGrams = (locker: UtilityLocker | undefined) => Object.entries(locker?.items ?? {})
  .reduce((total, [id, count]) => total + WHOLE_ITEM_CATALOG[id]!.gramsPerItem * count, 0)

export function validateLocker(locker: UtilityLocker): UtilityLocker {
  const { items, completedTicks } = locker
  if (Object.keys(locker).sort().join() !== 'completedTicks,items' || !Number.isSafeInteger(completedTicks) || completedTicks < 0 ||
      completedTicks > assemblyTicks || completedTicks > 0 && !lockerFunded(locker) || Object.entries(items).some(([id, count]) =>
        !Object.hasOwn(ingredients, id) || !Number.isSafeInteger(count) || count < 1 || count > ingredients[id as keyof typeof ingredients])) {
    throw Error('Invalid utility locker')
  }
  return locker
}

/** One tick of assembly. The last one waits for `finishLocker`. */
export const stepLocker = (locker: UtilityLocker): UtilityLocker =>
  lockerFunded(locker) && locker.completedTicks < assemblyTicks - 1 ? { ...locker, completedTicks: locker.completedTicks + 1 } : locker

/** The last tick, which puts a solid locker in place. The caller has checked that nobody stands there. */
export const finishLocker = (locker: UtilityLocker): UtilityLocker =>
  locker.completedTicks === assemblyTicks - 1 ? { ...locker, completedTicks: assemblyTicks } : locker

export const emptyLockerStore = (shipId: string): CraftingStore =>
  ({ id: lockerStoreId(shipId), shipId, items: {}, quantities: {}, capacityGrams, capacitySlots })

export type LockerRequest =
  | { readonly kind: 'plan-locker' }
  | { readonly kind: 'cancel-locker' }
  | { readonly kind: 'supply-locker'; readonly itemId: string; readonly count: number }

/** Settle one request. A cancelled plan returns every item, and a full one can no longer be cancelled. */
export function requestLocker(locker: UtilityLocker | undefined, inventory: ResourceInventory, request: LockerRequest):
  { readonly locker?: UtilityLocker; readonly inventory: ResourceInventory } {
  if (request.kind === 'plan-locker') {
    if (locker) throw Error('The locker mount is taken')
    return { locker: { items: {}, completedTicks: 0 }, inventory }
  }
  if (!locker) throw Error('No locker is planned')
  if (lockerFunded(locker)) throw Error('The locker has all its materials')
  if (request.kind === 'cancel-locker') {
    return { inventory: Object.entries(locker.items).reduce((load, [id, count]) =>
      addCountItem(load, id, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), inventory) }
  }
  const { itemId, count } = request
  const supplied = { ...locker, items: { ...locker.items, [itemId]: (locker.items[itemId] ?? 0) + count } }
  return { locker: validateLocker(supplied), inventory: removeCountItem(inventory, itemId, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) }
}
