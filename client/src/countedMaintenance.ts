import * as exact from './exact.ts'
import { BASE_MINING_WORK, MAX_MINING_WORK_PER_TICK } from './resourceGathering.ts'
import { removeCountItem, type CountItemCatalog, type ResourceCatalog, type ResourceInventory } from './resourceInventory.ts'

export type Ingredients = Readonly<Record<string, number>>

export interface CountedRepairRecipe {
  readonly id: string
  readonly itemId: string
  readonly hpPerItem: string
}

export interface ToolUpgradeRecipe {
  readonly id: string
  readonly ingredients: Ingredients
  readonly workUnitsPerTick: number
}

export interface CountedMaintenance {
  readonly repair?: CountedRepairRecipe
  readonly toolUpgrades?: readonly ToolUpgradeRecipe[]
}

export function ingredientGrams(itemId: string, count: number, items: CountItemCatalog): number {
  const item = Object.hasOwn(items, itemId) ? items[itemId] : undefined
  const grams = count * (item?.gramsPerItem ?? NaN)
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(grams) || grams < 1) throw Error('Invalid counted ingredient')
  return grams
}

export function countedRepairIngredients(recipe: CountedRepairRecipe, amount: string): Ingredients {
  const [n, d] = exact.div(exact.decode(amount), exact.decode(recipe.hpPerItem))
  const count = Number((n + d - 1n) / d)
  if (!recipe.id || n <= 0n || !Number.isSafeInteger(count) || count < 1) throw Error('Invalid counted repair')
  return { [recipe.itemId]: count }
}

export function takeIngredients(inventory: ResourceInventory, ingredients: Ingredients, resources: ResourceCatalog, items: CountItemCatalog): ResourceInventory {
  return Object.entries(ingredients).reduce((next, [id, count]) => removeCountItem(next, id, count, resources, items), inventory)
}

export function validateToolUpgrades(applied: readonly string[], definition: CountedMaintenance, catalog: CountItemCatalog): void {
  const recipes = definition.toolUpgrades ?? []
  if (!Array.isArray(applied) || applied.length > recipes.length || applied.some((id, i) => id !== recipes[i]!.id)) throw Error('Invalid gathering tool upgrade receipts')
  const ids = new Set<string>()
  let previousWork = BASE_MINING_WORK
  for (const recipe of recipes) {
    if (!recipe.id || ids.has(recipe.id) || !Object.keys(recipe.ingredients).length ||
      !Number.isSafeInteger(recipe.workUnitsPerTick) || recipe.workUnitsPerTick <= previousWork || recipe.workUnitsPerTick > MAX_MINING_WORK_PER_TICK) {
      throw Error('Invalid gathering tool upgrade recipe')
    }
    for (const [id, count] of Object.entries(recipe.ingredients)) ingredientGrams(id, count, catalog)
    ids.add(recipe.id)
    previousWork = recipe.workUnitsPerTick
  }
}
