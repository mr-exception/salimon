import type { ClientSession, Db } from 'mongodb'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import type { CraftingStore } from '../crafting/craftingSources'
import { exchange, offersNothing, type Offer } from '../crafting/exchange'
import { depositGear, onlyLooseGear, withdrawGear } from '../crafting/gear-custody'
import { gatherItem, moveItems } from '../crafting/resourceGathering'
import { addCountItem, resourceInventoryUsage, type CountedSource, type ResourceInventory } from '../crafting/resourceInventory'
import { GATHERING_TOOL_ID } from '../crafting/scoutFabricator'
import { OperationRejected } from '../simulation/critical-operations'
import type { outcropDepletion } from '../world/outcrop-depletion'
import { CharacterCustody, type CharacterBinding } from './character-custody'
import { lockerStoreId } from './utility-locker'
import { commitShipCustody, shipKey, type Ship } from './ship-custody'

export interface Cargo {
  readonly revision: number
  readonly inventory: ResourceInventory
  /** Characters only: what they learned to do with any gathering tool. */
  readonly toolUpgrades?: readonly string[]
}

export const cargoOf = ({ revision, inventory, toolUpgrades }: Cargo): Cargo => ({ revision, inventory, ...(toolUpgrades && { toolUpgrades }) })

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

export const holdsTool = ({ items }: Pick<ResourceInventory, 'items'>) => (items[GATHERING_TOOL_ID] ?? 0) > 0

export type ItemTransfer = ({ readonly itemId: string; readonly count: number } | { readonly gearId: string }) & {
  readonly containerId: string
  readonly direction: 'store' | 'take'
  /** Balances the requester saw. Any other change to either side refuses the transfer. */
  readonly carriedRevision: number
  readonly storedRevision: number
}

/** One side of an exchange, with the revision of the load that its owner agreed to. */
export interface ExchangeSide {
  readonly binding: CharacterBinding
  readonly carriedRevision: number
  readonly offer: Offer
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
  const { items, quantities, capacityGrams, capacitySlots, equipment } = store
  const inventory = { items, quantities, capacityGrams, capacitySlots, ...(equipment && { equipment }) }
  validateCountedCargo(inventory)
  if (!onlyLooseGear(inventory)) throw Error('Invalid ship storage')
  return { containerId, shipId: ship.shipId, revision: ship.revision, inventory }
}

/** The containers of one ship that this actor may use. A locker built into the ship is open to whoever may use its storage. */
export function grantedContainers({ shipId, containers, craftingGrants, state }: CargoShip, actorId: string) {
  const granted = craftingGrants.find(grant => grant.actorId === actorId)?.containerIds
    .filter(id => containers.some(container => container.id === id && container.shipId === shipId)) ?? []
  const lockerId = lockerStoreId(shipId)
  return granted.length && Object.hasOwn(state.stores, lockerId) ? [...granted, lockerId] : granted
}

/** Move whole items between canonical records inside the caller's fenced transaction. The caller has
 * already checked who is acting, their reach and their live session at the same tick. */
export function openItemCustody(db: Db, depletion: ReturnType<typeof outcropDepletion>) {
  const characters = new CharacterCustody<ResourceInventory>(db, validateCountedCargo)
  const ships = db.collection<CargoShip>('ship_custody')

  return {
    async carried(binding: CharacterBinding, session: ClientSession): Promise<Cargo> {
      return cargoOf(await characters.read(binding, session))
    },

    /** Give a character its first gathering tool, once ever. Without room for it, the character gets it at a later entry. */
    async issueTool(binding: CharacterBinding, session: ClientSession): Promise<void> {
      const { revision, inventory, toolIssued } = await characters.read(binding, session)
      if (toolIssued) return
      let next: ResourceInventory
      try { next = addCountItem(inventory, GATHERING_TOOL_ID, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) } catch { return }
      await characters.replace(binding, revision, next, session, { toolIssued: true })
    },

    /** Commit wear of a character's gear without a new revision. */
    wear: (binding: CharacterBinding, change: (inventory: ResourceInventory) => ResourceInventory, session: ClientSession) =>
      characters.wear(binding, change, session),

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
      const carried = cargoOf(await characters.read(binding, session))
      const { revision, inventory } = carried
      if (revision !== observed.carriedRevision) throw Error('Stale character inventory revision')
      if (!holdsTool(inventory)) throw Error('Gathering needs a tool')
      const source: CountedSource = { id: deposit.id, resourceId: deposit.itemId, remainingCount: observed.remaining }
      const next = gatherItem(inventory, source, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
      const { gramsPerItem } = WHOLE_ITEM_CATALOG[deposit.itemId]!
      await depletion.remove(deposit, (depositItems(deposit) - observed.remaining) * gramsPerItem, gramsPerItem, session)
      await characters.replace(binding, revision, next.inventory, session)
      return { carried: { ...carried, revision: revision + 1, inventory: next.inventory }, remaining: next.source.remainingCount }
    },

    /** Change what a character carries without moving anything to or from it, except materials that a tool upgrade spends. */
    async rearrange(binding: CharacterBinding, carriedRevision: number, session: ClientSession,
      change: (carried: Cargo) => Pick<Cargo, 'inventory' | 'toolUpgrades'>): Promise<Cargo> {
      const carried = cargoOf(await characters.read(binding, session))
      if (carried.revision !== carriedRevision) throw Error('Stale character inventory revision')
      let next: Pick<Cargo, 'inventory' | 'toolUpgrades'>
      // The load is valid here, so any error comes from what the player asked for.
      try {
        next = change(carried)
        validateCountedCargo(next.inventory)
      } catch (error) { throw new OperationRejected((error as Error).message) }
      await characters.replace(binding, carriedRevision, next.inventory, session, { toolUpgrades: next.toolUpgrades })
      return { ...carried, ...next, revision: carriedRevision + 1 }
    },

    /** Give each of two characters what the other one offers, or change nothing. Only the final loads have to fit.
     * The caller has already checked that both agreed to exactly this. */
    async exchange(sides: readonly [ExchangeSide, ExchangeSide], session: ClientSession): Promise<[Cargo, Cargo]> {
      const [first, second] = sides
      if (first.binding.characterId === second.binding.characterId) throw Error('An exchange needs two characters')
      if (sides.every(({ offer }) => offersNothing(offer))) throw Error('Nothing is offered')
      const before = [cargoOf(await characters.read(first.binding, session)), cargoOf(await characters.read(second.binding, session))] as const
      if (sides.some(({ carriedRevision }, side) => before[side]!.revision !== carriedRevision)) throw Error('Stale character inventory revision')
      let after: [ResourceInventory, ResourceInventory]
      // Both loads are valid here, so any error comes from what the players offered.
      try {
        after = exchange([before[0].inventory, before[1].inventory], [first.offer, second.offer])
        after.forEach(validateCountedCargo)
      } catch (error) { throw new OperationRejected((error as Error).message) }
      const settle = async (side: 0 | 1): Promise<Cargo> => {
        const { revision } = before[side]
        await characters.replace(sides[side].binding, revision, after[side], session)
        return { ...before[side], revision: revision + 1, inventory: after[side] }
      }
      return [await settle(0), await settle(1)]
    },

    /** Move whole items, or one loose suit or module, between a character and one container it may use. */
    async transfer(binding: CharacterBinding, shipId: string, request: ItemTransfer,
      session: ClientSession): Promise<{ carried: Cargo; stored: StoredCargo }> {
      const { containerId, direction } = request
      const ship = await ships.findOne({ _id: shipKey(binding.regionId, shipId), regionId: binding.regionId, shipId }, { session })
      if (!ship || !grantedContainers(ship, binding.actorId).includes(containerId)) throw Error('Ship storage is not authorized')
      const carried = cargoOf(await characters.read(binding, session))
      if (carried.revision !== request.carriedRevision || ship.revision !== request.storedRevision) {
        throw Error('Stale transfer revision')
      }
      const stored = storedCargo(ship, containerId)
      const [from, to] = direction === 'store' ? [carried, stored] : [stored, carried]
      let moved: { readonly from: ResourceInventory; readonly to: ResourceInventory }
      // Both inventories are valid here, so any error comes from what the player asked for.
      try {
        if ('gearId' in request) {
          const { gear, inventory } = withdrawGear(from.inventory, request.gearId)
          moved = { from: inventory, to: depositGear(to.inventory, gear) }
          validateCountedCargo(moved.to)
        } else moved = moveItems(from.inventory, to.inventory, request.itemId, request.count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
      } catch (error) { throw new OperationRejected((error as Error).message) }
      const [nextCarried, nextStored] = direction === 'store' ? [moved.from, moved.to] : [moved.to, moved.from]
      await characters.replace(binding, carried.revision, nextCarried, session)
      const store = { ...ship.state.stores[containerId]!, items: nextStored.items,
        ...(nextStored.equipment && { equipment: nextStored.equipment }) }
      const { revision } = await commitShipCustody(db, ship,
        { ...ship.state, stores: { ...ship.state.stores, [containerId]: store } }, session)
      return { carried: { ...carried, revision: carried.revision + 1, inventory: nextCarried },
        stored: { ...stored, revision, inventory: nextStored } }
    },
  }
}
