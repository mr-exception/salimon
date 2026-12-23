import { ingredientGrams, type CountedRepairRecipe, type Ingredients } from '../../core/src/crafting/counted-maintenance.ts'
import { BASE_MINING_WORK, MAX_MINING_WORK_PER_TICK } from './resourceGathering.ts'
import type { CountItemCatalog } from './resourceInventory.ts'

export * from '../../core/src/crafting/counted-maintenance.ts'

export interface ToolUpgradeRecipe {
  readonly id: string
  readonly ingredients: Ingredients
  readonly workUnitsPerTick: number
}

export interface CountedMaintenance {
  readonly repair?: CountedRepairRecipe
  readonly toolUpgrades?: readonly ToolUpgradeRecipe[]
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
