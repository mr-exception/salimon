import { loadCoreFuel, takeWaitingCoreFuel, type CoreFuelQueue } from '../../core/src/power/coreFuelQueue.ts'
import { integer, type ItemCatalog } from './itemInventory/ledger.ts'
import { addCountItem, removeCountItem, type CountItemCatalog, type ResourceCatalog, type ResourceInventory } from './resourceInventory.ts'

export * from '../../core/src/power/coreFuelQueue.ts'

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
