const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ratio } = require('../../dist/crafting/exact')
const { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } = require('../../dist/crafting/catalog')
const { freshModule, moduleCondition, moduleUseLimit, repairModule, settleModuleUse } = require('../../dist/ship/module-progression')

const thruster = { id: 'fixture-thruster', kind: 'thruster', baseDurability: '10/1', wearPerUnit: '1/3',
  repair: { id: 'fixture-repair', itemId: 'mineral', hpPerItem: '2/1' } }
const use = amount => ({ kind: 'energyQ', amount: ratio(amount) })

test('Funded energy wears a module exactly and cannot exceed its remaining durability', () => {
  const worn = settleModuleUse(thruster, freshModule(thruster), use(27n))
  assert.equal(worn.durability, '1/1')
  assert.deepEqual(moduleCondition(thruster, worn), { warning: 'critical', operational: true })
  assert.deepEqual(moduleUseLimit(thruster, worn), [3n, 1n])
  assert.throws(() => settleModuleUse(thruster, worn, use(4n)), /wear budget/)
  const broken = settleModuleUse(thruster, worn, use(3n))
  assert.deepEqual(moduleCondition(thruster, broken), { warning: 'broken', operational: false })
})

test('Repair takes whole items and restores only the requested durability', () => {
  const module = settleModuleUse(thruster, freshModule(thruster), use(30n))
  const state = { revision: 0, module, inventory: { capacityGrams: 10_000, capacitySlots: 12, items: { mineral: 3 }, quantities: {} } }
  const access = { permitted: true, safetyLocked: false, inactive: true, blueprints: new Set() }
  const { state: repaired, materialGrams } = repairModule(thruster, state, { revision: 0, amount: '3/1' }, access, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  assert.equal(repaired.module.durability, '3/1')
  assert.equal(repaired.inventory.items.mineral, 1)
  assert.equal(materialGrams, 2 * WHOLE_ITEM_CATALOG.mineral.gramsPerItem)
  assert.throws(() => repairModule(thruster, state, { revision: 0, amount: '3/1' }, { ...access, inactive: false },
    RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), /inactive/)
})
