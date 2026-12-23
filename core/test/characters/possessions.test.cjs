const assert = require('node:assert/strict')
const { test } = require('node:test')
const { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } = require('../../dist/crafting/catalog.js')
const { partitionCharacterPossessions, resolvePossessions } = require('../../dist/crafting/possessions.js')
const { freshEquipment } = require('../../dist/crafting/equipment.js')
const { addCountItem, removeCountItem, registerCountItems, startingResourceInventory, resourceInventoryUsage } =
  require('../../dist/crafting/resourceInventory.js')
const { exactCraftingCounts, reserveCraftingStock } = require('../../dist/crafting/craftingSources.js')

// Stands in for a rare or mission item: it has no content of its own yet, only R1 mass and stack rules.
const items = registerCountItems({ ...WHOLE_ITEM_CATALOG, 'mission-relic': { name: 'Test relic', gramsPerItem: 750, stackSize: 1 } })
const catalogs = [RESOURCE_CATALOG, items]
const stock = { ...startingResourceInventory(), items: { mineral: 5, biomass: 2, 'mission-relic': 1 }, equipment: freshEquipment() }

test('every catalog item can be dropped, handed over, stored as crafting stock and counted in the carry limits', () => {
  for (const id of Object.keys(items)) {
    const held = addCountItem(startingResourceInventory(), id, 1, ...catalogs)
    assert.deepEqual(resourceInventoryUsage(held, ...catalogs), { grams: items[id].gramsPerItem, slots: 1 }, id)
    assert.deepEqual(removeCountItem(held, id, 1, ...catalogs).items, {}, id)
    assert.doesNotThrow(() => exactCraftingCounts({ [id]: items[id].gramsPerItem }, items), id)
    const access = { shipId: 'scout', authorizedContainerIds: new Set(['locker']) }
    const definitions = { locker: { shipId: 'scout', capacitySlots: 10 } }
    const stores = { locker: { id: 'locker', shipId: 'scout', items: { [id]: 1 }, quantities: {} } }
    assert.doesNotThrow(() => reserveCraftingStock({ inventory: startingResourceInventory(), stores }, definitions, access,
      { [id]: 1 }, ...catalogs), id)
  }
  assert.throws(() => addCountItem(startingResourceInventory(), 'unregistered', 1, ...catalogs), /Unknown item/)
  assert.throws(() => registerCountItems({ fake: { gramsPerItem: 0, stackSize: 1 } }), /gramsPerItem/)
  assert.throws(() => registerCountItems({ fake: { gramsPerItem: 1, stackSize: 1, classification: 'primary' } }), /Invalid item definition/)
})

test('safe logout preserves everything; unsafe logout, transfer and death put every carried item in the loot', () => {
  const base = stock.equipment
  const carried = { ...base.instances[0], id: 'gear:0:carried', location: { kind: 'inventory' } }
  const inventory = { ...stock, equipment: { ...base, instances: [...base.instances, carried] } }
  assert.deepEqual(resolvePossessions(inventory, 'safe-logout', ...catalogs), { retained: inventory, loot: null })
  assert.equal(partitionCharacterPossessions(stock, ...catalogs).slots, 3)
  for (const event of ['unsafe-logout', 'transfer', 'death']) {
    const { retained, loot } = resolvePossessions(inventory, event, ...catalogs)
    assert.deepEqual(loot.items, inventory.items)
    assert.deepEqual(loot.equipment, inventory.equipment.instances)
    assert.equal(loot.grams, 13_250)
    assert.deepEqual(retained.items, {})
    assert.deepEqual(retained.equipment.instances, [])
  }
})
