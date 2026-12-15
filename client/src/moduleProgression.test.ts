import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advanceModuleUpgrade, beginModuleUpgrade, freshModule, moduleCondition, moduleFactor, moduleUseLimit,
  repairModule, restoreModule, settleModuleUse, type ModuleDefinition, type ModuleMaintenanceState } from './moduleProgression.ts'
import { ratio } from './exact.ts'
import { allocatePowerTick, type PowerLedger } from './flightPhysics/powerLedger.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from './resourceCatalog.ts'

const items = { mineral: 2, biomass: 2 }
const inventory = { capacityGrams: 10_000, capacitySlots: 12, items, quantities: {} }
const catalog = { ...WHOLE_ITEM_CATALOG, 'fixture-kit': { name: 'Fixture repair kit', gramsPerItem: 200, stackSize: 4 } }
const access = { permitted: true, safetyLocked: false, inactive: true, blueprints: new Set(['fixture-blueprint']) }
const tier = { blueprint: 'fixture-blueprint', multiplier: '3/2', ingredients: { mineral: 1, biomass: 2 }, commissioningQ: 12 }
const thruster: ModuleDefinition = { id: 'fixture-thruster', kind: 'thruster', baseDurability: '10/1', wearPerUnit: '1/3',
  upgrades: { aheadPower: [tier], reversePower: [tier], durability: [tier] },
  repair: { id: 'fixture-repair', itemId: 'fixture-kit', hpPerItem: '2/1' } }
const core: ModuleDefinition = { ...thruster, id: 'fixture-core', kind: 'core',
  upgrades: { capacity: [{ ...tier, commissioningQ: 0 }], durability: [{ ...tier, commissioningQ: 0 }] } }
const use = (whole: bigint) => ({ kind: 'energyQ' as const, amount: ratio(whole) })

test('exact funded energy reaches inclusive warnings then zero, without charging idle or denied work', () => {
  const initial = freshModule(thruster)
  assert.equal(settleModuleUse(thruster, initial, use(0n)), initial)
  const reduced = settleModuleUse(thruster, initial, use(23n))
  assert.equal(reduced.durability, '7/3')
  assert.equal(moduleCondition(thruster, reduced).warning, 'warning')
  assert.equal(moduleCondition(thruster, { ...initial, durability: '5/2' }).warning, 'warning')
  assert.equal(moduleCondition(thruster, { ...initial, durability: '251/100' }).warning, 'normal')
  const threshold = settleModuleUse(thruster, reduced, use(4n))
  assert.deepEqual(moduleCondition(thruster, threshold), { warning: 'critical', operational: true })
  assert.deepEqual(moduleUseLimit(thruster, threshold), [3n, 1n])
  assert.throws(() => settleModuleUse(thruster, threshold, use(4n)), /wear budget/)
  const exhausted = settleModuleUse(thruster, threshold, use(3n))
  assert.equal(exhausted.id, initial.id)
  assert.deepEqual(moduleCondition(thruster, exhausted), { warning: 'broken', operational: false })
  assert.throws(() => settleModuleUse(thruster, exhausted, use(1n)), /wear budget/)
  assert.throws(() => settleModuleUse(thruster, initial, { kind: 'work', amount: ratio(1n) }), /wear budget/)
  assert.throws(() => restoreModule(thruster, { ...initial, durability: '11/1' }), /durability/)
})

test('Core wear follows actual generated quanta and full reserve takes no durability', () => {
  const initial = freshModule(core)
  const reserve: PowerLedger = { version: 1, revision: 0, capacityQ: 100, safetyTargetQ: 0,
    safetyQ: 0, freeQ: 98, reservations: [] }
  const offer = { maxWatts: 30, availableQ: 30 }
  const partial = allocatePowerTick(reserve, 0, [], offer)
  assert.equal(partial.generatedQ, 2)
  const worn = settleModuleUse(core, initial, use(BigInt(partial.generatedQ)))
  assert.equal(worn.durability, '28/3')
  const full = allocatePowerTick(partial.state, 1, [], offer)
  assert.equal(full.generatedQ, 0)
  assert.equal(settleModuleUse(core, worn, use(BigInt(full.generatedQ))), worn)
})

test('passive cargo has no wear and the Fabricator requires actual configured active work', () => {
  const container = { id: 'fixture-locker', kind: 'container' } as const
  const state = freshModule(container)
  assert.equal(state.durability, null)
  assert.equal(settleModuleUse(container, state, { kind: 'work', amount: ratio(10n) }), state)
  const fabricator = { ...thruster, id: 'fixture-fab', kind: 'fabricator', upgrades: {} } as const
  const initial = freshModule(fabricator)
  assert.equal(settleModuleUse(fabricator, initial, { kind: 'work', amount: ratio(3n, 2n) }).durability, '19/2')
  assert.throws(() => settleModuleUse(fabricator, initial, use(1n)), /wear budget/)
})

test('an ordinary upgrade debits all whole inputs and pauses disabled until paid and commissioned', () => {
  const damaged = settleModuleUse(thruster, freshModule(thruster), use(3n))
  const initial: ModuleMaintenanceState = { revision: 4, module: damaged, inventory }
  const start = (state = initial, approved = access, revision = 4) => beginModuleUpgrade(thruster, state,
    { revision, property: 'aheadPower' }, approved, RESOURCE_CATALOG, catalog)
  const before = structuredClone(initial)
  assert.throws(() => start(initial, { ...access, permitted: false }), /unavailable/)
  assert.throws(() => start(initial, { ...access, safetyLocked: true }), /unavailable/)
  assert.throws(() => start(initial, { ...access, blueprints: new Set() }), /blueprint/)
  assert.throws(() => start({ ...initial, inventory: { ...inventory, items: { mineral: 1 } } }), /Insufficient/)
  assert.throws(() => start(initial, access, 3), /Stale/)
  assert.deepEqual(initial, before)
  const accepted = start()
  assert.deepEqual(accepted.state.inventory.items, { mineral: 1 })
  assert.equal(accepted.materialGrams, 2000)
  const active = accepted.state.module
  assert.equal(moduleCondition(thruster, active).operational, false)
  assert.throws(() => start(accepted.state, access, 5), /unavailable/)
  assert.throws(() => settleModuleUse(thruster, active, use(1n)), /wear budget/)
  assert.equal(advanceModuleUpgrade(thruster, active, 0, { safeToWork: false, commissioned: false }), active)
  assert.throws(() => advanceModuleUpgrade(thruster, active, 1, { safeToWork: false, commissioned: false }), /grant/)
  const partlyPaid = advanceModuleUpgrade(thruster, active, 5, { safeToWork: true, commissioned: false })
  const resumed = restoreModule(thruster, JSON.parse(JSON.stringify(partlyPaid)))
  assert.equal(resumed.commissioning?.remainingQ, 7)
  const notCommissioned = advanceModuleUpgrade(thruster, resumed, 7, { safeToWork: true, commissioned: false })
  assert.equal(moduleCondition(thruster, notCommissioned).operational, false)
  const done = advanceModuleUpgrade(thruster, notCommissioned, 0, { safeToWork: true, commissioned: true })
  assert.equal(moduleCondition(thruster, done).operational, true)
  assert.equal(done.durability, damaged.durability)
  assert.deepEqual(done.levels, { aheadPower: 1 })
  assert.deepEqual(moduleFactor(thruster, done, 'reversePower'), [1n, 1n])
  assert.deepEqual(moduleFactor(thruster, done, 'aheadPower'), [3n, 2n])
  assert.throws(() => start({ ...accepted.state, module: done }, access, 5), /limit/)
})

test('Core upgrade is instant and cannot heal a broken module; an inactive partial repair restores exactly its paid amount', () => {
  const initial = { revision: 0, module: settleModuleUse(core, freshModule(core), use(30n)),
    inventory: { ...inventory, items: { ...items, 'fixture-kit': 2 } } }
  const upgraded = beginModuleUpgrade(core, initial, { revision: 0, property: 'durability' }, access, RESOURCE_CATALOG, catalog).state
  assert.equal(upgraded.module.id, initial.module.id)
  assert.equal(upgraded.module.commissioning, null)
  assert.equal(upgraded.module.durability, '0/1')
  assert.equal(moduleCondition(core, upgraded.module).operational, false)
  const repair = (amount: string, approved = access, revision = 1) => repairModule(core, upgraded,
    { revision, amount }, approved, RESOURCE_CATALOG, catalog)
  assert.throws(() => repair('3/2', { ...access, inactive: false }), /inactive/)
  assert.throws(() => repair('16/1'), /missing durability/)
  assert.throws(() => repair('5/1'), /Insufficient/)
  assert.throws(() => repair('3/2', access, 0), /Stale/)
  const repaired = repair('3/2')
  assert.equal(repaired.state.module.durability, '3/2')
  assert.equal(repaired.state.inventory.items['fixture-kit'], 1)
  assert.equal(repaired.materialGrams, 200)
  assert.equal(moduleCondition(core, repaired.state.module).operational, true)
  assert.deepEqual(repaired.state.module.levels, { durability: 1 })
  assert.equal(upgraded.module.durability, '0/1')
  assert.equal(upgraded.inventory.items['fixture-kit'], 2)
  const full = { ...initial, module: freshModule(core) }
  assert.throws(() => repairModule(core, full, { revision: 0, amount: '1/1' }, access, RESOURCE_CATALOG, catalog), /missing durability/)
})
