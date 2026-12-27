import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from './catalog.ts'
import { depositGear, withdrawGear } from './gear-custody.ts'
import { removeCountItem, resourceInventoryUsage, type ResourceInventory } from './resourceInventory.ts'

/** What one side of an exchange gives: whole items by catalog ID, and loose gear by identity. A suit brings its installed modules. */
export interface Offer {
  readonly items: Readonly<Record<string, number>>
  readonly gear: readonly string[]
}

export const emptyOffer: Offer = { items: {}, gear: [] }
export const offersNothing = ({ items, gear }: Offer) => !gear.length && !Object.keys(items).length

function give(inventory: ResourceInventory, { items, gear }: Offer) {
  let rest = inventory
  for (const [id, count] of Object.entries(items)) rest = removeCountItem(rest, id, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  const given = gear.flatMap(id => {
    const taken = withdrawGear(rest, id)
    rest = taken.inventory
    return taken.gear
  })
  return { rest, items, gear: given }
}

function receive(inventory: ResourceInventory, { items, gear }: Pick<ReturnType<typeof give>, 'items' | 'gear'>): ResourceInventory {
  const sum = { ...inventory.items }
  for (const [id, count] of Object.entries(items)) sum[id] = (sum[id] ?? 0) + count
  const next = { ...inventory, items: sum }
  return gear.length ? depositGear(next, gear) : next
}

/** Both loads after an exchange. Neither has to fit on the way, so two full characters can swap. The caller checks the results.
 * An offer of something that its side does not hold loose is an error. */
export function exchange(loads: readonly [ResourceInventory, ResourceInventory], offers: readonly [Offer, Offer]): [ResourceInventory, ResourceInventory] {
  const first = give(loads[0], offers[0]), second = give(loads[1], offers[1])
  return [receive(first.rest, second), receive(second.rest, first)]
}

/** Whether a load weighs more, or takes more slots, than its owner can carry. */
export function overfull(inventory: ResourceInventory) {
  const { grams, slots } = resourceInventoryUsage({ ...inventory, capacityGrams: Number.MAX_SAFE_INTEGER, capacitySlots: Number.MAX_SAFE_INTEGER }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  return grams > inventory.capacityGrams || slots > inventory.capacitySlots
}
