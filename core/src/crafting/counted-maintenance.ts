import * as exact from './exact.ts'
import { removeCountItem, type CountItemCatalog, type ResourceCatalog, type ResourceInventory } from './resourceInventory.ts'

export type Ingredients = Readonly<Record<string, number>>

export interface CountedRepairRecipe {
  readonly id: string
  readonly itemId: string
  readonly hpPerItem: string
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
