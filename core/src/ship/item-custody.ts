import type { ClientSession, Db } from 'mongodb'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import type { CraftingStore } from '../crafting/craftingSources'
import { gatherItem, moveItems } from '../crafting/resourceGathering'
import { resourceInventoryUsage, type CountedSource, type ResourceInventory } from '../crafting/resourceInventory'
import { OperationRejected } from '../simulation/critical-operations'
import type { outcropDepletion } from '../world/outcrop-depletion'
import { CharacterCustody, type CharacterBinding } from './character-custody'
import { commitShipCustody, shipKey, type Ship } from './ship-custody'

export interface Cargo {
  readonly revision: number
  readonly inventory: ResourceInventory
}

/** One storage container. Its revision is that of the ship record which owns it. */
export interface StoredCargo extends Cargo {
  readonly containerId: string
  readonly shipId: string
}

/** A published outcrop which yields whole items of one catalog type. */
export interface Deposit {
  readonly id: string
  readonly itemId: keyof typeof WHOLE_ITEM_CATALOG
  readonly initialGrams: number
}

export interface ItemTransfer {
  readonly containerId: string
  readonly direction: 'store' | 'take'
  readonly itemId: string
  readonly count: number
  /** Balances the requester saw. Any other change to either side refuses the transfer. */
  readonly carriedRevision: number
  readonly storedRevision: number
}

type CargoShip = Ship<{ stores: Readonly<Record<string, CraftingStore>> }>

export const depositItems = ({ itemId, initialGrams }: Deposit) => Math.floor(initialGrams / WHOLE_ITEM_CATALOG[itemId]!.gramsPerItem)

export function validateCountedCargo(inventory: Readonly<ResourceInventory>) {
  if (Object.keys(inventory.quantities).length) throw Error('Item custody requires whole-item counts')
  return resourceInventoryUsage(inventory, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
}

/** The verified contents of one container. */
export function storedCargo(ship: CargoShip, containerId: string): StoredCargo {
  const store = Object.hasOwn(ship.state.stores, containerId) ? ship.state.stores[containerId] : undefined
  if (!store?.items || store.id !== containerId || store.shipId !== ship.shipId || store.capacitySlots === undefined) {
    throw Error('Invalid ship storage')
  }
  const { items, quantities, capacityGrams, capacitySlots } = store
  const inventory = { items, quantities, capacityGrams, capacitySlots }
  validateCountedCargo(inventory)
  return { containerId, shipId: ship.shipId, revision: ship.revision, inventory }
}

/** The containers of one ship that this actor may use. */
export const grantedContainers = ({ shipId, containers, craftingGrants }: CargoShip, actorId: string) =>
  craftingGrants.find(grant => grant.actorId === actorId)?.containerIds
    .filter(id => containers.some(container => container.id === id && container.shipId === shipId)) ?? []

/** Move whole items between canonical records inside the caller's fenced transaction. The caller has
 * already checked who is acting, their reach and their live session at the same tick. */
export function openItemCustody(db: Db, depletion: ReturnType<typeof outcropDepletion>) {
  const characters = new CharacterCustody<ResourceInventory>(db, validateCountedCargo)
  const ships = db.collection<CargoShip>('ship_custody')

  return {
    async carried(binding: CharacterBinding, session: ClientSession): Promise<Cargo> {
      const { revision, inventory } = await characters.read(binding, session)
      return { revision, inventory }
    },

    /** Every container in one region that this actor may use. */
    async stored(regionId: string, actorId: string, session: ClientSession) {
      const usable = await ships.find({ regionId, 'craftingGrants.actorId': actorId }, { session }).sort({ _id: 1 }).toArray()
      return usable.flatMap(ship => grantedContainers(ship, actorId).map(id => storedCargo(ship, id)))
    },

    remaining: async (deposit: Deposit, session: ClientSession) => {
      const { gramsPerItem } = WHOLE_ITEM_CATALOG[deposit.itemId]!
      const removed = await depletion.removedGrams(deposit, session)
      if (removed % gramsPerItem) throw Error('Outcrop depletion is not a whole item count')
      return depositItems(deposit) - removed / gramsPerItem
    },

    /** Credit one whole item and debit exactly its mass from the outcrop. */
    async gather(binding: CharacterBinding, deposit: Deposit, observed: { readonly remaining: number; readonly carriedRevision: number },
      session: ClientSession): Promise<{ carried: Cargo; remaining: number }> {
      const { revision, inventory } = await characters.read(binding, session)
      if (revision !== observed.carriedRevision) throw Error('Stale character inventory revision')
      const source: CountedSource = { id: deposit.id, resourceId: deposit.itemId, remainingCount: observed.remaining }
      const next = gatherItem(inventory, source, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
      const { gramsPerItem } = WHOLE_ITEM_CATALOG[deposit.itemId]!
      await depletion.remove(deposit, (depositItems(deposit) - observed.remaining) * gramsPerItem, gramsPerItem, session)
      await characters.replace(binding, revision, next.inventory, session)
      return { carried: { revision: revision + 1, inventory: next.inventory }, remaining: next.source.remainingCount }
    },

    /** Move whole items between a character and one container it may use. */
    async transfer(binding: CharacterBinding, shipId: string, request: ItemTransfer,
      session: ClientSession): Promise<{ carried: Cargo; stored: StoredCargo }> {
      const { containerId, direction, itemId, count } = request
      const ship = await ships.findOne({ _id: shipKey(binding.regionId, shipId), regionId: binding.regionId, shipId }, { session })
      if (!ship || !grantedContainers(ship, binding.actorId).includes(containerId)) throw Error('Ship storage is not authorized')
      const carried = await characters.read(binding, session)
      if (carried.revision !== request.carriedRevision || ship.revision !== request.storedRevision) {
        throw Error('Stale transfer revision')
      }
      const stored = storedCargo(ship, containerId)
      const [from, to] = direction === 'store' ? [carried, stored] : [stored, carried]
      let moved: ReturnType<typeof moveItems>
      // Both inventories are valid here, so any error comes from what the player asked for.
      try { moved = moveItems(from.inventory, to.inventory, itemId, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) }
      catch (error) { throw new OperationRejected((error as Error).message) }
      const [nextCarried, nextStored] = direction === 'store' ? [moved.from, moved.to] : [moved.to, moved.from]
      await characters.replace(binding, carried.revision, nextCarried, session)
      const store = { ...ship.state.stores[containerId]!, items: nextStored.items }
      const { revision } = await commitShipCustody(db, ship,
        { ...ship.state, stores: { ...ship.state.stores, [containerId]: store } }, session)
      return { carried: { revision: carried.revision + 1, inventory: nextCarried },
        stored: { ...stored, revision, inventory: nextStored } }
    },
  }
}
