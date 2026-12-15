import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exactCraftingCounts, reserveCraftingIngredients } from './craftingSources.ts'
import { GEAR_DEFINITIONS } from './equipment.ts'
import { BENCH_WATTS, GEAR_RECIPES } from './gearBench.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from './resourceCatalog.ts'

// Owner decision fixtures. The runtime does not import these proposals.
const provisional = {
  'module:temperature:t1': { mineral: 1, biomass: 1 },
  'module:radiation:t1': { mineral: 1 },
  'module:poison:t1': { mineral: 1, biomass: 1 },
  'module:temperature:t2': { mineral: 2, biomass: 1 },
  'module:radiation:t2': { mineral: 2, biomass: 1 },
  'module:poison:t2': { mineral: 2, biomass: 1 },
} as const

test('exact-only option preserves the existing costs of the suit and three tier 3 modules', () => {
  const accepted: Record<string, object> = {}
  const unavailable: string[] = []
  for (const [id, { mineral, biomass }] of Object.entries(GEAR_RECIPES)) {
    try {
      accepted[id] = exactCraftingCounts({ mineral, biomass }, WHOLE_ITEM_CATALOG)
    } catch (error) {
      assert.match((error as Error).message, /whole item count/i)
      unavailable.push(id)
    }
  }
  assert.deepEqual(accepted, {
    'suit:basic': { mineral: 2, biomass: 2 },
    'module:temperature:t3': { mineral: 3, biomass: 2 },
    'module:radiation:t3': { mineral: 3, biomass: 2 },
    'module:poison:t3': { mineral: 3, biomass: 2 },
  })
  assert.deepEqual(unavailable.sort(), Object.keys(provisional).sort())
})

test('provisional option can reserve every recipe exactly and keeps the approved power and output quantities', () => {
  const access = { shipId: 'ship:scout', authorizedContainerIds: new Set<string>() }
  for (const [id, counts] of Object.entries(provisional)) {
    const recipe = GEAR_RECIPES[id]!
    const mineralGrams = counts.mineral * WHOLE_ITEM_CATALOG.mineral!.gramsPerItem
    const biomassGrams = ('biomass' in counts ? counts.biomass : 0) * WHOLE_ITEM_CATALOG.biomass!.gramsPerItem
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
    assert.equal(outputGrams, id.endsWith(':t1') ? 500 : 1000, id)
    assert.equal(recipe.ticks * BENCH_WATTS / 60, id.endsWith(':t1') ? 30_000 : 60_000, id)
    assert.equal(candidate.reservedGrams - outputGrams,
      id.endsWith(':t2') ? 1500 : id === 'module:radiation:t1' ? 500 : 1000, id)
  }
})
