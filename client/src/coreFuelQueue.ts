import { integer, type ItemCatalog } from './itemInventory/ledger.ts'
import { addCountItem, removeCountItem, type CountItemCatalog, type ResourceCatalog, type ResourceInventory } from './resourceInventory.ts'

export const CORE_FUEL_POSITIONS = 5

export interface FuelPosition {
  readonly itemId: string
  readonly generatedJ60: bigint
}

export type CoreFuelQueue = readonly (FuelPosition | null)[]

export const emptyCoreFuelQueue = (): CoreFuelQueue => Array.from({ length: CORE_FUEL_POSITIONS }, () => null)

function fuelYield(catalog: ItemCatalog, itemId: string): bigint {
  const item = catalog.get(itemId)
  if (item.unique || item.yieldJoules === undefined) throw Error('Item is not eligible Core fuel')
  return BigInt(item.yieldJoules) * 60n
}

export function validateCoreFuelQueue(catalog: ItemCatalog, queue: CoreFuelQueue): void {
  if (queue.length !== CORE_FUEL_POSITIONS) throw Error('Invalid Core fuel positions')
  let active = 0
  for (const position of queue) {
    if (position === null) continue
    const yieldJ60 = fuelYield(catalog, position.itemId)
    if (typeof position.generatedJ60 !== 'bigint' || position.generatedJ60 < 0n || position.generatedJ60 >= yieldJ60) throw Error('Invalid Core fuel progress')
    if (position.generatedJ60 > 0n) active++
  }
  if (active > 1) throw Error('Multiple active Core fuel items')
}

export function loadCoreFuel(catalog: ItemCatalog, queue: CoreFuelQueue, slot: number, itemId: string): CoreFuelQueue {
  validateCoreFuelQueue(catalog, queue)
  fuelYield(catalog, itemId)
  if (queue[slot] !== null) throw Error('Core position is occupied or invalid')
  return queue.map((position, index) => index === slot ? { itemId, generatedJ60: 0n } : position)
}

export function takeWaitingCoreFuel(catalog: ItemCatalog, queue: CoreFuelQueue, slot: number) {
  validateCoreFuelQueue(catalog, queue)
  const fuel = queue[slot]
  if (!fuel || fuel.generatedJ60 !== 0n) throw Error('Only waiting Core fuel may be withdrawn')
  return { itemId: fuel.itemId, queue: queue.map((position, index) => index === slot ? null : position) }
}

/** One 60 Hz generation step. The caller owns reserve allocation and atomic publication.
 * At full reserve this neither selects fuel nor banks unused generation.
 */
export function generateCoreFuel(catalog: ItemCatalog, queue: CoreFuelQueue, maxWatts: number, headroomJ60: bigint) {
  validateCoreFuelQueue(catalog, queue)
  integer(maxWatts, 0)
  if (typeof headroomJ60 !== 'bigint' || headroomJ60 < 0n) throw Error('Invalid reserve headroom')
  const next = [...queue]
  let available = BigInt(maxWatts) < headroomJ60 ? BigInt(maxWatts) : headroomJ60
  const completed: string[] = []
  const eligible = next.flatMap((fuel, slot) => {
    if (!fuel) return []
    return [{ slot, fuel, yieldJ60: fuelYield(catalog, fuel.itemId) }]
  }).sort((a, b) => {
    const aActive = a.fuel.generatedJ60 > 0n, bActive = b.fuel.generatedJ60 > 0n
    if (aActive !== bActive) return aActive ? -1 : 1
    if (a.yieldJ60 !== b.yieldJ60) return a.yieldJ60 > b.yieldJ60 ? -1 : 1
    return a.fuel.itemId < b.fuel.itemId ? -1 : a.fuel.itemId > b.fuel.itemId ? 1 : a.slot - b.slot
  })
  let generatedJ60 = 0n
  for (const { slot, fuel, yieldJ60 } of eligible) {
    if (available === 0n) break
    const remaining = yieldJ60 - fuel.generatedJ60
    const amount = remaining < available ? remaining : available
    generatedJ60 += amount
    available -= amount
    if (amount === remaining) {
      next[slot] = null
      completed.push(fuel.itemId)
    } else {
      next[slot] = { itemId: fuel.itemId, generatedJ60: fuel.generatedJ60 + amount }
    }
  }
  return { queue: next, generatedJ60, completed }
}

/** Report whole input mass separately from the energy fraction while the active-item
 * physical mass policy is pending. Completed inputs have already left the queue.
 */
export function coreFuelMass(catalog: ItemCatalog, queue: CoreFuelQueue) {
  validateCoreFuelQueue(catalog, queue)
  let waitingGrams = 0n, activeInputGrams = 0n
  for (const fuel of queue) {
    if (!fuel) continue
    const grams = BigInt(catalog.get(fuel.itemId).unitGrams)
    if (fuel.generatedJ60 === 0n) waitingGrams += grams
    else activeInputGrams = grams
  }
  return { waitingGrams, activeInputGrams }
}

/** Decode a fresh-format snapshot without coercing, rounding or reordering slots. */
export function decodeCoreFuelQueue(catalog: ItemCatalog, value: unknown): CoreFuelQueue {
  if (!Array.isArray(value) || value.length !== CORE_FUEL_POSITIONS) throw Error('Invalid Core fuel snapshot')
  const queue: CoreFuelQueue = Array.from(value, entry => {
    if (entry === null) return null
    if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join() !== 'generatedJ60,itemId' ||
      typeof entry.itemId !== 'string' || typeof entry.generatedJ60 !== 'string' ||
      !/^(0|[1-9][0-9]{0,17})$/.test(entry.generatedJ60)) throw Error('Invalid Core fuel snapshot position')
    return { itemId: entry.itemId, generatedJ60: BigInt(entry.generatedJ60) }
  })
  validateCoreFuelQueue(catalog, queue)
  return queue
}

export type FuelTransfer = { readonly slot: number; readonly revision: number } &
  ({ readonly kind: 'load'; readonly itemId: string } | { readonly kind: 'take' })

/** Prepare the two sides of a transfer for a single revision-bound save. */
export function transferCoreFuel(
  catalog: ItemCatalog, queue: CoreFuelQueue, carried: ResourceInventory, expectedRevision: number,
  command: FuelTransfer, resources: ResourceCatalog, items: CountItemCatalog,
) {
  integer(expectedRevision, 0)
  if (command.revision !== expectedRevision) throw Error('Stale Core fuel transfer')
  const taken = command.kind === 'take' ? takeWaitingCoreFuel(catalog, queue, command.slot) : undefined
  const id = command.kind === 'load' ? command.itemId : taken!.itemId
  if (!Object.hasOwn(items, id) || items[id]!.gramsPerItem !== catalog.get(id).unitGrams) throw Error('Core fuel catalog differs from carried stock')
  return command.kind === 'load'
    ? { queue: loadCoreFuel(catalog, queue, command.slot, id), inventory: removeCountItem(carried, id, 1, resources, items) }
    : { queue: taken!.queue, inventory: addCountItem(carried, id, 1, resources, items) }
}
