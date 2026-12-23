import type { EquipmentState } from './equipment.ts'
import { countItemDefinition, removeCountItem, wholeMaterialCount, type CountItemCatalog, type ResourceCatalog, type ResourceInventory } from './resourceInventory.ts'
export interface CraftingStoreDefinition {
  readonly shipId: string
  readonly capacityGrams: number
  readonly capacitySlots?: number
  /** Project contributions stay in custody even when the project ID is granted. */
  readonly constructionRequirements?: Readonly<Record<string, number>>
}
export interface CraftingStore extends Omit<CraftingStoreDefinition, 'constructionRequirements'> {
  readonly id: string
  readonly items?: Readonly<Record<string, number>>
  /** Loose gear, with each stored suit's own modules. */
  readonly equipment?: EquipmentState
  readonly quantities: Readonly<Record<string, number>>
}
type Stores = Readonly<Record<string, CraftingStore>>
type ResourceStoreCatalog = Readonly<Record<string, CraftingStoreDefinition>>
interface ResourceLedger {
  readonly revision: number
  readonly inventory: ResourceInventory
  readonly stores: Stores
}

interface CraftingAccess {
  readonly shipId: string
  readonly authorizedContainerIds: ReadonlySet<string>
}

export type CraftingIngredients = Readonly<Record<string, number>>

/** Only already-authorized shared containers on the machine's ship are eligible.
 * The composing authority supplies access under its revision/commit lock.
 */
function craftingContainers(ledger: Pick<ResourceLedger, 'stores'>, definitions: ResourceStoreCatalog, access: CraftingAccess) {
  return [...access.authorizedContainerIds].sort().flatMap(id => {
    const declared = Object.hasOwn(definitions, id) ? definitions[id] : undefined
    const store = Object.hasOwn(ledger.stores, id) ? ledger.stores[id] : undefined
    if (!store?.items || declared?.capacitySlots === undefined || Object.hasOwn(declared, 'constructionRequirements') ||
        Object.hasOwn(store, 'constructionRequirements') || store.shipId !== access.shipId || declared.shipId !== access.shipId) return []
    return [store]
  })
}

export function craftingAvailable(ledger: ResourceLedger, definitions: ResourceStoreCatalog, access: CraftingAccess, itemId: string): number {
  const available = craftingContainers(ledger, definitions, access).reduce(
    (count, store) => count + (store.items?.[itemId] ?? 0), ledger.inventory.items[itemId] ?? 0)
  if (!Number.isSafeInteger(available) || available < 0) throw Error('Invalid crafting stock')
  return available
}

export function exactCraftingCounts(grams: CraftingIngredients, items: CountItemCatalog): CraftingIngredients {
  return Object.fromEntries(Object.entries(grams).filter(([, amount]) => amount !== 0).map(([id, amount]) => {
    return [id, wholeMaterialCount(amount, countItemDefinition(items, id))]
  }))
}

/** All debits are candidate state, so a failed ingredient or stale revision has no effects. */
export function reserveCraftingIngredients(
  ledger: ResourceLedger, revision: number, definitions: ResourceStoreCatalog, access: CraftingAccess,
  recipe: CraftingIngredients, resources: ResourceCatalog, items: CountItemCatalog,
) {
  if (!Number.isSafeInteger(revision) || revision !== ledger.revision) throw Error('Stale crafting revision')
  return reserveCraftingStock(ledger, definitions, access, recipe, resources, items)
}

/** Pure stock proposal for callers that already own the custody revision check. */
export function reserveCraftingStock(
  ledger: Pick<ResourceLedger, 'inventory' | 'stores'>, definitions: ResourceStoreCatalog, access: CraftingAccess,
  recipe: CraftingIngredients, resources: ResourceCatalog, items: CountItemCatalog,
) {
  const containers = craftingContainers(ledger, definitions, access)
  let inventory = ledger.inventory, reservedGrams = 0
  const stores = { ...ledger.stores }
  const ingredients = Object.entries(recipe)
  if (!ingredients.length) throw Error('Empty crafting recipe')
  for (const [id, count] of ingredients) {
    if (!Number.isSafeInteger(count) || count < 1) throw Error('Invalid crafting ingredient')
    reservedGrams += count * countItemDefinition(items, id).gramsPerItem
    if (!Number.isSafeInteger(reservedGrams)) throw Error('Crafting mass exceeds exact range')
    const carried = Math.min(count, inventory.items[id] ?? 0)
    if (carried) inventory = removeCountItem(inventory, id, carried, resources, items)
    let remaining = count - carried
    for (const store of containers) {
      const current = stores[store.id]!, stock = current.items!
      const issued = Math.min(remaining, stock[id] ?? 0)
      if (!issued) continue
      const next = { ...stock }
      const balance = stock[id]! - issued
      if (balance) next[id] = balance
      else delete next[id]
      stores[store.id] = { ...current, items: next }
      remaining -= issued
      if (remaining === 0) break
    }
    if (remaining) throw Error(`Insufficient crafting stock: ${id}`)
  }
  return { inventory, stores, reservedGrams }
}
