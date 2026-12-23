import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog.ts'
import { addCountItem, removeCountItem, type ResourceInventory } from '../crafting/resourceInventory.ts'
import { coreFuelMass, decodeCoreFuelQueue, encodeCoreFuelQueue, generateCoreFuel, loadCoreFuel, takeWaitingCoreFuel,
  type StoredCoreFuelQueue } from './coreFuelQueue.ts'
import { allocatePowerTick, type PowerLedger, type PowerRequest } from './powerLedger.ts'
import { SCOUT_FUEL_CATALOG_VERSION, scoutCountedFuelCatalog } from './scoutFuelCatalog.ts'

export interface CountedFuelCustody {
  readonly catalogVersion: typeof SCOUT_FUEL_CATALOG_VERSION
  readonly maxWatts: number
  readonly queue: StoredCoreFuelQueue
  readonly converted: Readonly<Record<string, number>>
}

const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0

export function validateCountedFuel(fuel: CountedFuelCustody) {
  if (!fuel || fuel.catalogVersion !== SCOUT_FUEL_CATALOG_VERSION || !nonnegative(fuel.maxWatts)) throw Error('Invalid counted fuel custody')
  if (!fuel.converted || typeof fuel.converted !== 'object' || Array.isArray(fuel.converted)) {
    throw Error('Invalid counted fuel conversion ledger')
  }
  for (const [id, count] of Object.entries(fuel.converted)) {
    scoutCountedFuelCatalog.get(id)
    if (!nonnegative(count) || count === 0) throw Error('Invalid converted fuel item count')
  }
  return decodeCoreFuelQueue(scoutCountedFuelCatalog, fuel.queue)
}

/** Whole-item mass in the Core. An item under conversion keeps its full mass until it is spent. */
export function countedFuelGrams(fuel: CountedFuelCustody) {
  const { waitingGrams, activeInputGrams } = coreFuelMass(scoutCountedFuelCatalog, decodeCoreFuelQueue(scoutCountedFuelCatalog, fuel.queue))
  return Number(waitingGrams + activeInputGrams)
}

/** Fund one tick's loads from stored charge, then convert fuel into the headroom that is left. */
export function settleCoreTick(power: PowerLedger, fuel: CountedFuelCustody | undefined, requests: readonly PowerRequest[]) {
  if (!fuel) return { allocation: allocatePowerTick(power, power.revision, requests, { maxWatts: 0, availableQ: 0 }) }
  const { maxWatts } = fuel
  const queue = decodeCoreFuelQueue(scoutCountedFuelCatalog, fuel.queue)
  const offer = generateCoreFuel(scoutCountedFuelCatalog, queue, maxWatts, BigInt(maxWatts))
  const allocation = allocatePowerTick(power, power.revision, requests, { maxWatts, availableQ: Number(offer.generatedJ60) })
  const accepted = allocation.generatedQ === Number(offer.generatedJ60) ? offer
    : generateCoreFuel(scoutCountedFuelCatalog, queue, maxWatts, BigInt(allocation.generatedQ))
  const before = coreFuelMass(scoutCountedFuelCatalog, queue)
  const after = coreFuelMass(scoutCountedFuelCatalog, accepted.queue)
  const retired = accepted.completed.reduce((total, id) => total + BigInt(scoutCountedFuelCatalog.get(id).unitGrams), 0n)
  if (accepted.generatedJ60 !== BigInt(allocation.generatedQ) ||
      before.waitingGrams + before.activeInputGrams !== after.waitingGrams + after.activeInputGrams + retired) {
    throw Error('Counted fuel conservation mismatch')
  }
  const converted = { ...fuel.converted }
  for (const id of accepted.completed) {
    const count = (converted[id] ?? 0) + 1
    if (!nonnegative(count)) throw Error('Converted fuel item count overflow')
    converted[id] = count
  }
  return { allocation, fuel: { ...fuel, converted, queue: encodeCoreFuelQueue(accepted.queue) }, retiredGrams: Number(retired) }
}

export type CoreFuelExchange =
  | { readonly kind: 'load'; readonly slot: number; readonly itemId: string }
  | { readonly kind: 'take'; readonly slot: number }

/** Move one whole item between a character's load and one Core position. */
export function exchangeCoreFuel(fuel: CountedFuelCustody, carried: ResourceInventory, request: CoreFuelExchange) {
  const queue = validateCountedFuel(fuel)
  if (request.kind === 'load') {
    const { slot, itemId } = request
    return { fuel: { ...fuel, queue: encodeCoreFuelQueue(loadCoreFuel(scoutCountedFuelCatalog, queue, slot, itemId)) },
      inventory: removeCountItem(carried, itemId, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) }
  }
  const taken = takeWaitingCoreFuel(scoutCountedFuelCatalog, queue, request.slot)
  return { fuel: { ...fuel, queue: encodeCoreFuelQueue(taken.queue) },
    inventory: addCountItem(carried, taken.itemId, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) }
}
