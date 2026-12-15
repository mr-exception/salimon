import { decode } from '../exact.ts'

export interface ItemDefinition {
  id: string
  unitGrams: number
  stackLimit: number
  unique: boolean
  yieldJoules?: number
}

export interface ItemInstance {
  id: string
  itemId: string
  condition: string
}

// Counts represent interchangeable units. Occupied slots are computed with
// packed stacks; individual instance slots are always separate.
export interface Contents {
  counts: { itemId: string; count: number }[]
  instances: ItemInstance[]
}

export interface Capacity {
  grams: number
  slots: number
}

export interface Location extends Contents {
  id: string
  capacity: Capacity
  withdrawers: string[]
  depositors: string[]
}

export type Selection = { itemId: string; count: number } | { instanceId: string }
export interface Transfer {
  source: string
  destination: string
  revision: bigint
  selection: Selection
}

export function integer(value: number, minimum: number) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError('Invalid integer')
}

export class ItemCatalog {
  #items = new Map<string, ItemDefinition>()

  constructor(items: readonly ItemDefinition[]) {
    for (const item of items) {
      if (!item.id || this.#items.has(item.id) || typeof item.unique !== 'boolean') throw new Error('Invalid catalog identity')
      integer(item.unitGrams, 1)
      integer(item.stackLimit, 1)
      if (item.unique && item.stackLimit !== 1) throw new Error('Unique items cannot stack')
      if (item.yieldJoules !== undefined) integer(item.yieldJoules, 1)
      this.#items.set(item.id, Object.freeze({ ...item }))
    }
  }

  find(id: string): Readonly<ItemDefinition> | undefined {
    return this.#items.get(id)
  }

  get(id: string): Readonly<ItemDefinition> {
    const item = this.find(id)
    if (!item) throw new Error('Unknown item')
    return item
  }
}

export function usage(catalog: ItemCatalog, contents: Contents) {
  let grams = 0n
  let slots = 0n
  const countIds = new Set<string>()
  for (const { itemId, count } of contents.counts) {
    const item = catalog.get(itemId)
    integer(count, 1)
    if (item.unique || countIds.has(itemId)) throw new Error('Invalid stackable contents')
    countIds.add(itemId)
    const limit = BigInt(item.stackLimit)
    grams += BigInt(count) * BigInt(item.unitGrams)
    slots += (BigInt(count) + limit - 1n) / limit
  }
  const instanceIds = new Set<string>()
  for (const instance of contents.instances) {
    const item = catalog.get(instance.itemId)
    if (!item.unique || !instance.id || instanceIds.has(instance.id) || decode(instance.condition)[0] < 0n) {
      throw new Error('Invalid unique instance')
    }
    instanceIds.add(instance.id)
    grams += BigInt(item.unitGrams)
    slots++
  }
  return { grams, slots }
}

function checkCapacity(catalog: ItemCatalog, location: Location) {
  integer(location.capacity.grams, 0)
  integer(location.capacity.slots, 0)
  const used = usage(catalog, location)
  if (used.grams > BigInt(location.capacity.grams) || used.slots > BigInt(location.capacity.slots)) {
    throw new Error('Capacity exceeded')
  }
}

/** Single-process fixture authority. Callers supply an already trusted
 * principal. A future durable adapter must compare and commit atomically. */
export class InventoryLedger {
  #locations = new Map<string, Location>()
  #revision = 0n
  readonly #catalog: ItemCatalog

  constructor(catalog: ItemCatalog, locations: readonly Location[]) {
    this.#catalog = catalog
    const instances = new Set<string>()
    for (const location of locations) {
      if (!location.id || this.#locations.has(location.id)) throw new Error('Invalid location identity')
      checkCapacity(catalog, location)
      for (const { id } of location.instances) {
        if (instances.has(id)) throw new Error('Duplicate instance across locations')
        instances.add(id)
      }
      this.#locations.set(location.id, structuredClone(location))
    }
  }

  snapshot() {
    return { revision: this.#revision, locations: structuredClone([...this.#locations.values()]) }
  }

  transfer(principal: string, request: Transfer): bigint {
    if (request.revision !== this.#revision) throw new Error('Stale inventory revision')
    const source = this.#locations.get(request.source)
    const destination = this.#locations.get(request.destination)
    if (!source || !destination || source === destination) throw new Error('Invalid transfer locations')
    if (!source.withdrawers.includes(principal) || !destination.depositors.includes(principal)) {
      throw new Error('Transfer denied')
    }

    const from = structuredClone(source)
    const to = structuredClone(destination)
    const selection = request.selection
    if ('instanceId' in selection) {
      const index = from.instances.findIndex(item => item.id === selection.instanceId)
      if (index < 0) throw new Error('Instance unavailable')
      to.instances.push(...from.instances.splice(index, 1))
    } else {
      integer(selection.count, 1)
      const index = from.counts.findIndex(item => item.itemId === selection.itemId)
      const stock = from.counts[index]
      if (!stock || stock.count < selection.count) throw new Error('Insufficient units')
      stock.count -= selection.count
      if (stock.count === 0) from.counts.splice(index, 1)
      const existing = to.counts.find(item => item.itemId === selection.itemId)
      if (existing) existing.count += selection.count
      else to.counts.push({ itemId: selection.itemId, count: selection.count })
    }
    checkCapacity(this.#catalog, to)
    this.#locations.set(from.id, from)
    this.#locations.set(to.id, to)
    return ++this.#revision
  }
}
