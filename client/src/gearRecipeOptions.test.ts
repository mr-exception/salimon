import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reserveCraftingIngredients } from './craftingSources.ts'
import { GEAR_DEFINITIONS } from './equipment.ts'
import { benchMaterialGrams, BENCH_WATTS, COUNTED_GEAR_INGREDIENTS, GEAR_RECIPES } from './gearBench.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from './resourceCatalog.ts'

test('every fresh Gear Bench recipe reserves its counted catalog cost and retains its funded duration', () => {
  assert.deepEqual(Object.keys(COUNTED_GEAR_INGREDIENTS), Object.keys(GEAR_RECIPES))
  const access = { shipId: 'ship:scout', authorizedContainerIds: new Set<string>() }
  for (const [id, counts] of Object.entries(COUNTED_GEAR_INGREDIENTS)) {
    const recipe = GEAR_RECIPES[id]!
    const mineralGrams = counts.mineral! * WHOLE_ITEM_CATALOG.mineral!.gramsPerItem
    const biomassGrams = (counts.biomass ?? 0) * WHOLE_ITEM_CATALOG.biomass!.gramsPerItem
    assert.equal(counts.mineral, Math.ceil(recipe.mineral / WHOLE_ITEM_CATALOG.mineral!.gramsPerItem), id)
    assert.equal(biomassGrams, Math.ceil(recipe.biomass / WHOLE_ITEM_CATALOG.biomass!.gramsPerItem) * WHOLE_ITEM_CATALOG.biomass!.gramsPerItem, id)
    const inventory = { items: counts, quantities: {}, capacityGrams: 10_000, capacitySlots: 12 }
    const ledger = { revision: 1, inventory, stores: {}, sources: {} }
    const candidate = reserveCraftingIngredients(ledger, 1, {}, access, counts, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
    const outputGrams = GEAR_DEFINITIONS[id]!.grams
    assert.equal(candidate.reservedGrams, mineralGrams + biomassGrams, id)
    assert.deepEqual(candidate.inventory.items, {}, id)
    assert.deepEqual(ledger.inventory.items, counts, id)
    assert.throws(() => reserveCraftingIngredients({ ...ledger, inventory: { ...inventory, items: {} } },
      1, {}, access, counts, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), /Insufficient/)
    assert.deepEqual(benchMaterialGrams(id, WHOLE_ITEM_CATALOG), { mineral: mineralGrams, biomass: biomassGrams }, id)
    const [seconds, loss] = id.startsWith('suit:') || id.startsWith('stabilizer:') ? [60, 0] : id.endsWith(':t3') ? [60, 2500]
      : id.endsWith(':t2') ? [30, 1500] : [15, id === 'module:radiation:t1' ? 500 : 1000]
    assert.equal(recipe.ticks, seconds! * 60, id)
    assert.equal(recipe.ticks * BENCH_WATTS / 60, seconds! * 2000, id)
    assert.equal(candidate.reservedGrams - outputGrams, loss, id)
  }
})
