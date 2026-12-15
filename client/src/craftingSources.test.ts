import assert from 'node:assert/strict'
import { test } from 'node:test'
import { craftingAvailable, exactCraftingCounts, reserveCraftingIngredients } from './craftingSources.ts'
import { ResourceSession, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from './resourceSession.ts'
import { createTopDownState, PLAYER_ID, stepTopDown } from './topDownRuntime.ts'
import { point2 } from './topDownFrames.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from './scoutResourceContainer.ts'
import { FABRICATOR_INPUT_ID, FABRICATOR_RECIPE_ID, FABRICATOR_TICKS, MARKER_KIT_ID } from './scoutFabricator.ts'

const ore = 'source:landing:mineral:01'
function fixture(atBench = false, countedMachines = false) {
  let bytes: string | null = null, failing = false
  const storage = { getItem: () => bytes, setItem: (_key: string, value: string) => {
    if (failing) throw Error('quota')
    bytes = value
  } }
  const initial = createTopDownState('interior', true)
  const world = { ...initial, entities: initial.entities.map(e => e.id === PLAYER_ID
    ? { ...e, anchor: { frame: 'ship:scout' as const, point: atBench ? point2(.8, 1.1) : point2(-.65, 3.9) } } : e) }
  const live = new ResourceSession(storage, world, undefined, undefined, () => 0, { expectedSave: null, wholeCargo: true, countedMachines }, undefined, true)
  const open = () => new ResourceSession(storage, world, undefined, undefined, () => 0, undefined, undefined, true)
  const gather = (grams: number) => live.transfer({ revision: live.snapshot.revision, resourceId: 'mineral', grams,
    from: { kind: 'source', id: ore }, to: { kind: 'player' } })
  return { live, open, storage, gather, fail: (value: boolean) => { failing = value } }
}

test('player first then authorized same-ship containers in stable order, with all-or-nothing rejection', () => {
  const { live, gather } = fixture()
  assert.ok(gather(1000))
  const defs = Object.fromEntries(['a', 'b', 'denied', 'remote'].map(id => [id,
    { shipId: id === 'remote' ? 'ship:other' : 'ship:scout', capacitySlots: 10, capacityGrams: 10000 }]))
  const stores = Object.fromEntries(Object.entries(defs).map(([id, def]) => [id, { ...def, id, items: { mineral: 2 }, quantities: {} }]))
  const ledger = { ...live.snapshot, stores }
  const access = { shipId: 'ship:scout', authorizedContainerIds: new Set(['b', 'a', 'remote']) }
  const reserve = (count: number, revision = ledger.revision) =>
    reserveCraftingIngredients(ledger, revision, defs, access, { mineral: count }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  assert.equal(craftingAvailable(ledger, defs, access, 'mineral'), 5)
  assert.throws(() => reserve(6), /Insufficient/)
  assert.throws(() => reserve(1, ledger.revision - 1), /Stale/)
  assert.equal(ledger.inventory.items.mineral, 1)
  assert.equal(stores.a!.items.mineral, 2)
  const candidate = reserve(4)
  assert.equal(candidate.reservedGrams, 4000)
  assert.equal(candidate.inventory.items.mineral, undefined)
  assert.equal(candidate.stores.a!.items?.mineral, undefined)
  assert.equal(candidate.stores.b!.items?.mineral, 1)
  assert.equal(candidate.stores.denied!.items?.mineral, 2)
  assert.equal(candidate.stores.remote!.items?.mineral, 2)
  assert.throws(() => exactCraftingCounts({ mineral: 1500 }, WHOLE_ITEM_CATALOG), /whole item count/i)
})

test('direct Fabricator reserves once, restores job after reload, advances through paid ticks and claims once', () => {
  const { live, open, storage, gather, fail } = fixture()
  assert.equal(live.error, '')
  assert.equal(live.snapshot.stores[FABRICATOR_INPUT_ID], undefined)
  assert.equal(live.startFabricator(FABRICATOR_RECIPE_ID, live.snapshot.revision), false)
  assert.ok(gather(2000))
  assert.ok(live.deposit('mineral', 1000, live.snapshot.revision))
  assert.equal(live.availableCraftingItems('mineral'), 2)
  const before = storage.getItem()
  fail(true)
  assert.equal(live.startFabricator(FABRICATOR_RECIPE_ID, live.snapshot.revision), false)
  assert.equal(storage.getItem(), before)
  fail(false)
  const retry = open()
  const mass = retry.payload().shipGrams
  assert.ok(retry.startFabricator(FABRICATOR_RECIPE_ID, retry.snapshot.revision), retry.feedback)
  assert.equal(retry.snapshot.inventory.items.mineral, undefined)
  assert.equal(retry.snapshot.stores[SCOUT_RESOURCE_CONTAINER_ID]!.items?.mineral, 1)
  assert.equal(retry.payload().shipGrams, mass)
  const restored = open()
  assert.equal(restored.error, '')
  assert.equal(restored.snapshot.fabricator.job?.reservedGrams, 1000)
  assert.equal(restored.startFabricator(FABRICATOR_RECIPE_ID, restored.snapshot.revision), false)
  for (let tick = 0; tick < FABRICATOR_TICKS; tick++) restored.advance(stepTopDown(restored.world, [0, 0]))
  const tray = restored.snapshot.fabricator.tray!
  assert.equal(tray.itemId, MARKER_KIT_ID)
  assert.equal(restored.payload().shipGrams, mass)
  assert.ok(restored.claimFabricator(tray.jobId, restored.snapshot.revision))
  assert.equal(restored.claimFabricator(tray.jobId, restored.snapshot.revision), false)
  assert.equal(open().snapshot.inventory.items[MARKER_KIT_ID], 1)
  assert.equal(open().payload().shipGrams, mass)
})


test('direct Gear Bench accepts only exact existing recipes and retains the existing job cost', () => {
  const { live, gather, storage, open } = fixture(true)
  assert.ok(gather(2000))
  assert.ok(live.transfer({ revision: live.snapshot.revision, resourceId: 'biomass', grams: 1000,
    from: { kind: 'source', id: 'source:landing:biology:01' }, to: { kind: 'player' } }))
  const before = storage.getItem()
  assert.equal(live.startBench('module:temperature:t1', live.snapshot.revision), false)
  assert.equal(storage.getItem(), before)
  const mass = live.payload().shipGrams
  assert.ok(live.startBench('suit:basic', live.snapshot.revision), live.feedback)
  assert.deepEqual(live.snapshot.inventory.items, {})
  assert.equal(live.snapshot.bench.job?.remainingTicks, 3600)
  assert.equal(live.payload().shipGrams, mass)
  assert.equal(open().snapshot.bench.job?.recipeId, 'suit:basic')
})


test('counted machines keep paid Fabricator work paused until queued Core fuel delivers energy', () => {
  const { live, gather, storage, open } = fixture(false, true)
  assert.ok(gather(2000))
  const seed = JSON.parse(storage.getItem()!)
  seed.core.spentJ60 = seed.core.reserveJ60
  seed.core.reserveJ60 = 0
  seed.fabricator.otherSpentJ60 = seed.core.spentJ60
  storage.setItem('', JSON.stringify(seed))
  const paused = open()
  assert.ok(paused.startFabricator(FABRICATOR_RECIPE_ID, paused.snapshot.revision), paused.feedback)
  paused.advance(stepTopDown(paused.world, [0, 0]))
  assert.equal(paused.snapshot.fabricator.job!.powerPaused, true)
  assert.equal(paused.snapshot.fabricator.job!.remainingTicks, FABRICATOR_TICKS)
  const restored = open()
  const nearCore = { ...restored.world, entities: restored.world.entities.map(entity => entity.id === PLAYER_ID
    ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(.8, 1.8) } } : entity) }
  restored.world = nearCore
  assert.ok(restored.changeCoreFuel({ kind: 'load', slot: 0, itemId: 'mineral', revision: restored.snapshot.revision }), restored.feedback)
  restored.advance(stepTopDown(restored.world, [0, 0]))
  assert.equal(restored.snapshot.fabricator.job!.remainingTicks, FABRICATOR_TICKS - 1)
  assert.equal(restored.snapshot.fabricator.job!.powerPaused, false)
  assert.equal(restored.snapshot.core.spentJ60 - seed.core.spentJ60, 5000)
  assert.equal(restored.snapshot.core.reserveJ60, 5000)
  assert.equal(restored.snapshot.coreFuel![0]!.generatedJ60, 10_000n)
  assert.equal(restored.snapshot.convertedGrams.mineral, undefined)
  assert.equal(open().error, '')
})
