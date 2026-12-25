import { randomUUID } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import type { Loot, LootAnchor, LootOutcome } from '../characters/loot-custody'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { withdrawGear } from '../crafting/gear-custody'
import { removeCountItem, resourceInventoryUsage, type ResourceInventory } from '../crafting/resourceInventory'
import type { LiveTick } from '../ship/ship-custody'
import { exactLoot } from './physical-recovery'

/** Whole items, or one loose piece of gear. A suit brings its modules. */
export type Droppable = { readonly itemId: string; readonly count: number } | { readonly gearId: string }

/** Take something out of a load. Everything that leaves the load is in the dropped part. */
export function splitLoad(inventory: ResourceInventory, item: Droppable): { readonly inventory: ResourceInventory; readonly dropped: Loot } {
  const { rest, dropped } = 'gearId' in item ? withoutGear(inventory, item.gearId) :
    { rest: removeCountItem(inventory, item.itemId, item.count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), dropped: exactLoot({ [item.itemId]: item.count }, []) }
  const [before, after] = [inventory, rest].map(load => resourceInventoryUsage(load, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG).grams) as [number, number]
  if (before - after !== dropped.grams) throw Error('Drop conservation failed')
  return { inventory: rest, dropped }
}

function withoutGear(inventory: ResourceInventory, gearId: string) {
  const { gear, inventory: rest } = withdrawGear(inventory, gearId)
  return { rest, dropped: exactLoot({}, gear) }
}

/** Create one public container for what a character put down. The caller holds the region owner's fence, has verified
 * the place and takes the same things out of the load in this transaction. */
export async function placeDropped(db: Db, dropped: Loot, { runId, operationId, tick, frame, proofId }: LootAnchor &
  { readonly runId: string; readonly operationId: string; readonly tick: LiveTick }, session: ClientSession) {
  const _id = randomUUID()
  await db.collection<LootOutcome>('character_loot_outcomes').insertOne(
    { _id, version: 1, runId, reason: 'dropped', operationId, tick, frame, proofId, ...dropped }, { session })
  return _id
}
