import assert from 'node:assert/strict'
import { test } from 'node:test'
import { craftingAvailable, exactCraftingCounts, reserveCraftingIngredients } from './craftingSources.ts'
import { ResourceSession, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from './resourceSession.ts'
import { createTopDownState, PLAYER_ID, stepTopDown } from './topDownRuntime.ts'
import { point2 } from './topDownFrames.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from './scoutResourceContainer.ts'
import { FABRICATOR_INPUT_ID, FABRICATOR_RECIPE_ID, FABRICATOR_TICKS, MARKER_KIT_ID } from './scoutFabricator.ts'
import { LOCKER_CARGO_ID, LOCKER_MOUNT_ID, PLAYTEST_CONSTRUCTION_STORES } from './scoutConstructionPlaytest.ts'

const ore = 'source:landing:mineral:01'
const biomass = 'source:landing:biology:01'
function moveAboard(session: ResourceSession, x: number, y: number) {
  session.world = { ...session.world, entities: session.world.entities.map(entity => entity.id === PLAYER_ID
    ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(x, y) } } : entity) }
}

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
  const open = (now = 0) => new ResourceSession(storage, createTopDownState('interior', true), undefined, undefined, () => now, undefined, undefined, true)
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
  // A matching saved ship ID cannot override the trusted store declaration.
  stores.remote = { ...stores.remote!, shipId: 'ship:scout' }
  const ledger = { ...live.snapshot, stores }
  const access = { shipId: 'ship:scout', authorizedContainerIds: new Set(['b', 'a', 'remote']) }
  const reserve = (count: number, revision = ledger.revision) =>
    reserveCraftingIngredients(ledger, revision, defs, access, { mineral: count }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  assert.equal(craftingAvailable(ledger, defs, access, 'mineral'), 5)
  assert.equal(craftingAvailable({ ...ledger, stores: { ...stores, a: { ...stores.a!, shipId: 'ship:other' } } }, defs, access, 'mineral'), 3)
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

test('competing Fabricator sessions cannot reuse stock at the same saved revision', () => {
  const { live, gather, open, storage } = fixture(false, true)
  assert.ok(gather(1000))
  assert.ok(live.deposit('mineral', 1000, live.snapshot.revision))
  const second = open()
  const commonRevision = live.snapshot.revision
  assert.equal(second.snapshot.revision, commonRevision)
  assert.equal(second.availableCraftingItems('mineral'), 1)
  assert.ok(live.startFabricator(FABRICATOR_RECIPE_ID, commonRevision), live.feedback)
  const saved = storage.getItem()
  assert.equal(second.startFabricator(FABRICATOR_RECIPE_ID, commonRevision), false)
  assert.match(second.error, /changed elsewhere/)
  assert.equal(storage.getItem(), saved)
  const restored = open()
  assert.equal(restored.snapshot.revision, commonRevision + 1)
  assert.equal(restored.snapshot.fabricator.started, 1)
  assert.equal(restored.snapshot.fabricator.job?.reservedGrams, 1000)
  assert.equal(restored.snapshot.stores[SCOUT_RESOURCE_CONTAINER_ID]!.items?.mineral, undefined)
  assert.equal(restored.startFabricator(FABRICATOR_RECIPE_ID, commonRevision), false)
  assert.equal(storage.getItem(), saved)
})

test('a crafting grant cannot make locker project contributions available', () => {
  const { live } = fixture()
  const defs = PLAYTEST_CONSTRUCTION_STORES
  const { shipId, capacityGrams, capacitySlots } = defs[LOCKER_MOUNT_ID]
  const mount = { id: LOCKER_MOUNT_ID, shipId, capacityGrams, capacitySlots, items: { mineral: 1 }, quantities: {} }
  const locker = { id: LOCKER_CARGO_ID, ...defs[LOCKER_CARGO_ID], items: { mineral: 1 }, quantities: {} }
  const ledger = { ...live.snapshot, stores: { [LOCKER_MOUNT_ID]: mount, [LOCKER_CARGO_ID]: locker } }
  const access = { shipId: 'ship:scout', authorizedContainerIds: new Set([LOCKER_MOUNT_ID, LOCKER_CARGO_ID]) }
  const reserve = (count: number) => reserveCraftingIngredients(ledger, ledger.revision, defs, access,
    { mineral: count }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  assert.equal(craftingAvailable(ledger, defs, access, 'mineral'), 1)
  assert.throws(() => reserve(2), /Insufficient crafting stock/)
  const candidate = reserve(1)
  assert.equal(candidate.reservedGrams, 1000)
  assert.deepEqual(candidate.stores[LOCKER_MOUNT_ID]?.items, { mineral: 1 })
  assert.deepEqual(candidate.stores[LOCKER_CARGO_ID]?.items, {})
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


test('counted Tier 2 crafting draws carried material first, then charges and claims exactly once', () => {
  const { live, gather, storage, open, fail } = fixture(true, true)
  const recipe = 'module:temperature:t2'
  assert.ok(gather(3000))
  assert.ok(live.deposit('mineral', 2000, live.snapshot.revision))
  const underfunded = storage.getItem()
  assert.equal(live.startBench(recipe, live.snapshot.revision), false)
  assert.equal(storage.getItem(), underfunded)
  assert.ok(live.transfer({ revision: live.snapshot.revision, resourceId: 'biomass', grams: 500,
    from: { kind: 'source', id: biomass }, to: { kind: 'player' } }))
  const before = storage.getItem()
  const revision = live.snapshot.revision
  assert.equal(live.startBench(recipe, revision - 1), false)
  fail(true)
  assert.equal(live.startBench(recipe, revision), false)
  assert.equal(storage.getItem(), before)
  fail(false)
  const session = open(), mass = session.payload().shipGrams, openingQ = session.snapshot.core.reserveJ60
  assert.ok(session.startBench(recipe, revision), session.feedback)
  assert.deepEqual(session.snapshot.inventory.items, {})
  assert.equal(session.snapshot.stores[SCOUT_RESOURCE_CONTAINER_ID]!.items?.mineral, 1)
  assert.equal(session.payload().shipGrams, mass)
  const reloaded = open()
  assert.equal(reloaded.snapshot.bench.job?.remainingTicks, 1800)
  for (let tick = 0; tick < 1800; tick++) reloaded.advance(stepTopDown(reloaded.world, [0, 0]))
  assert.equal(reloaded.snapshot.core.reserveJ60, openingQ - 3_600_000)
  assert.equal(reloaded.payload().shipGrams, mass - 1500)
  const ready = open(), tray = ready.snapshot.bench.tray!
  assert.equal(tray.recipeId, recipe)
  assert.ok(ready.claimBench(tray.jobId, ready.snapshot.revision))
  assert.equal(ready.claimBench(tray.jobId, ready.snapshot.revision), false)
  assert.equal(ready.payload().shipGrams, mass - 1500)
  assert.deepEqual(open().snapshot.inventory.equipment?.instances.filter(gear => gear.definitionId === recipe).map(gear => gear.id), ['gear:0:bench-1'])
})

test('both jobs share one paid clock across shortage, failed writes and checkpoint replay', () => {
  const { live, gather, open, storage, fail } = fixture(false, true)
  assert.ok(gather(4000))
  assert.ok(live.transfer({ revision: live.snapshot.revision, resourceId: 'biomass', grams: 1000,
    from: { kind: 'source', id: biomass }, to: { kind: 'player' } }))
  const seed = JSON.parse(storage.getItem()!)
  seed.core.spentJ60 = seed.core.reserveJ60 - 5000
  seed.core.reserveJ60 = 5000
  seed.fabricator.otherSpentJ60 = seed.core.spentJ60
  storage.setItem('', JSON.stringify(seed))

  const session = open()
  const mass = session.payload().shipGrams
  assert.ok(session.startFabricator(FABRICATOR_RECIPE_ID, session.snapshot.revision), session.feedback)
  moveAboard(session, .8, 1.1)
  assert.ok(session.startBench('suit:basic', session.snapshot.revision), session.feedback)
  session.advance(stepTopDown(session.world, [0, 0]))
  assert.equal(session.snapshot.fabricator.job?.remainingTicks, 1199)
  assert.equal(session.snapshot.bench.job?.remainingTicks, 3600)
  assert.equal(session.snapshot.bench.job?.powerPaused, true)
  assert.equal(session.snapshot.core.reserveJ60, 0)
  assert.equal(session.payload().shipGrams, mass)

  const resumed = open(60_000)
  assert.equal(resumed.snapshot.fabricator.job?.remainingTicks, 1199)
  assert.equal(resumed.snapshot.bench.job?.remainingTicks, 3600)
  moveAboard(resumed, .8, 1.8)
  assert.ok(resumed.changeCoreFuel({ kind: 'load', slot: 0, itemId: 'mineral', revision: resumed.snapshot.revision }), resumed.feedback)
  const checkpoint = storage.getItem()!
  fail(true)
  resumed.advance(stepTopDown(resumed.world, [0, 0]))
  assert.notEqual(resumed.error, '')
  assert.equal(storage.getItem(), checkpoint)
  assert.equal(resumed.snapshot.fabricator.job?.remainingTicks, 1199)
  assert.equal(resumed.snapshot.bench.job?.remainingTicks, 3600)
  assert.equal(resumed.snapshot.coreFuel?.[0]?.generatedJ60, 0n)
  fail(false)

  const foreground = open()
  for (let tick = 0; tick < 3; tick++) foreground.advance(stepTopDown(foreground.world, [0, 0]))
  const paid = foreground.snapshot
  assert.equal(paid.fabricator.job?.remainingTicks, 1196)
  assert.equal(paid.bench.job?.remainingTicks, 3597)
  assert.equal(paid.bench.job?.powerPaused, false)
  assert.equal(paid.core.spentJ60 - seed.core.spentJ60, 26_000)
  assert.equal(paid.core.reserveJ60, 9000)
  assert.equal(paid.coreFuel?.[0]?.generatedJ60, 30_000n)
  assert.equal(foreground.payload().shipGrams, mass)

  // The real browser entry point accepts a batch of simulation ticks. A
  // wall-clock timeout alone has no authority to originate that batch.
  storage.setItem('', checkpoint)
  const batched = open()
  batched.advance({ ...stepTopDown(batched.world, [0, 0]), tick: batched.world.tick + 3 })
  const reloaded = open()
  assert.equal(reloaded.error, '')
  assert.deepEqual(reloaded.snapshot.core, paid.core)
  assert.deepEqual(reloaded.snapshot.coreFuel, paid.coreFuel)
  assert.deepEqual(reloaded.snapshot.bench, paid.bench)
  assert.deepEqual(reloaded.snapshot.fabricator, paid.fabricator)
  assert.deepEqual(reloaded.snapshot.inventory, paid.inventory)
  assert.equal(reloaded.payload().shipGrams, mass)
})


test('counted machines keep paid Fabricator work paused until queued Core fuel delivers energy', () => {
  const { gather, storage, open } = fixture(false, true)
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
