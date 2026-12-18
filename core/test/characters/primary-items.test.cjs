const assert = require('node:assert/strict')
const { test } = require('node:test')
const { PRIMARY_ITEM_CATALOG, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } = require('../../dist/crafting/catalog.js')
const { registerPrimaryItems, assertOrdinaryItemUse, partitionCharacterPossessions, resolvePossessions } =
  require('../../dist/crafting/primaryItems.js')
const { freshEquipment } = require('../../dist/crafting/equipment.js')
const { addCountItem, registerCountItems, startingResourceInventory, resourceInventoryUsage } =
  require('../../dist/crafting/resourceInventory.js')
const { exactCraftingCounts, reserveCraftingStock } = require('../../dist/crafting/craftingSources.js')
const catalog = registerPrimaryItems({ 'fixture-only': { classification: 'primary', name: 'Test' } }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
const primary = { id: 'fixture-item-1', definitionId: 'fixture-only', runId: 'run-a' }
const stock = { ...startingResourceInventory(), items: { mineral: 5, biomass: 2 }, equipment: freshEquipment() }
const catalogs = [RESOURCE_CATALOG, WHOLE_ITEM_CATALOG, catalog]

test('only trusted explicitly registered, disjoint types can enter protected custody', () => {
  assert.equal(PRIMARY_ITEM_CATALOG.has(primary.definitionId), false)
  assert.throws(() => registerPrimaryItems({ mineral: { classification: 'primary', name: 'Forged' } },
    RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), /overlapping/)
  assert.throws(() => registerPrimaryItems({ missing: { name: 'Missing classification' } },
    RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), /Invalid/)
  for (const forged of [
    { ...primary, definitionId: 'mineral', classification: 'primary' }, { ...primary, runId: 'run-b' },
    { ...primary, definitionId: 'unknown' }, { ...primary, id: stock.equipment.instances[0].id },
  ]) assert.throws(() => partitionCharacterPossessions('run-a', { inventory: stock, primary: [forged] }, ...catalogs), /Invalid/)
  assert.throws(() => partitionCharacterPossessions('run-a', { inventory: stock, primary: [primary, primary] }, ...catalogs), /duplicate/)
  assert.deepEqual(resourceInventoryUsage(stock, ...catalogs.slice(0, 2)), { grams: 6000, slots: 2 })
  assert.equal(partitionCharacterPossessions('run-a', { inventory: stock, primary: [primary] }, ...catalogs).slots, 2)
  assert.throws(() => registerCountItems({ fake: { gramsPerItem: 0, stackSize: 1 } }), /gramsPerItem/)
})

test('ordinary destinations and counted crafting cannot accept primary items', () => {
  for (const use of ['drop', 'gift', 'trade', 'storage', 'dismantle', 'fabrication-input', 'fabrication-output', 'loot', 'duplicate']) {
    assert.throws(() => assertOrdinaryItemUse(catalog, primary.definitionId, use), /Primary item/)
    assert.doesNotThrow(() => assertOrdinaryItemUse(catalog, 'mineral', use))
  }
  for (const items of [WHOLE_ITEM_CATALOG, { ...WHOLE_ITEM_CATALOG,
    [primary.definitionId]: { gramsPerItem: 1, stackSize: 1, classification: 'primary' } }]) {
    const access = { shipId: 'scout', authorizedContainerIds: new Set(['locker']) }
    const definitions = { locker: { shipId: 'scout', capacitySlots: 10 } }
    const stores = { locker: { id: 'locker', shipId: 'scout', items: { [primary.definitionId]: 1 }, quantities: {} } }
    assert.throws(() => reserveCraftingStock({ inventory: stock, stores }, definitions, access,
      { [primary.definitionId]: 1 }, RESOURCE_CATALOG, items), /item/i)
    assert.throws(() => exactCraftingCounts({ [primary.definitionId]: 1 }, items), /item/i)
    assert.throws(() => addCountItem(stock, primary.definitionId, 1, RESOURCE_CATALOG, items), /item/i)
  }
})

test('safe logout preserves all identities; unsafe logout, transfer and death conserve ordinary equipment and counts', () => {
  const base = stock.equipment
  const carried = { ...base.instances[0], id: 'gear:0:carried', location: { kind: 'inventory' } }
  const inventory = { ...stock, equipment: { ...base, instances: [...base.instances, carried] } }
  const input = { inventory, primary: [primary] }
  assert.deepEqual(resolvePossessions('run-a', input, 'safe-logout', ...catalogs), { retained: input, loot: null })
  for (const event of ['unsafe-logout', 'transfer', 'death']) {
    const { retained, loot } = resolvePossessions('run-a', input, event, ...catalogs)
    assert.deepEqual(loot.items, inventory.items)
    assert.deepEqual(loot.equipment, inventory.equipment.instances)
    assert.equal(loot.grams, 12_500)
    assert.deepEqual(retained.inventory.items, {})
    assert.deepEqual(retained.inventory.equipment.instances, [])
    assert.deepEqual(retained.primary, event === 'death' ? [] : [primary])
    assert.equal(JSON.stringify(loot).includes(primary.id), false)
  }
})
