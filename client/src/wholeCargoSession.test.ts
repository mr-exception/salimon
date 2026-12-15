import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ResourceContainerInteraction } from './resourceContainerInteraction.ts'
import { ResourceSession } from './resourceSession.ts'
import { SCOUT_RESOURCE_CONTAINER_ID as storage, SCOUT_RESOURCE_STORES } from './scoutResourceContainer.ts'
import { SCOUT_CORE_FUEL_ID, CORE_YIELD_J } from './scoutEnergyCore.ts'
import { createTopDownState, PLAYER_ID, stepTopDown, type TopDownState } from './topDownRuntime.ts'
import { point2 } from './topDownFrames.ts'
import { resourceInventoryUsage } from './resourceInventory.ts'
import { RESOURCE_CATALOG } from './resourceCatalog.ts'
import { FABRICATOR_RECIPE_ID, FABRICATOR_TICKS, MARKER_KIT_ID } from './scoutFabricator.ts'
import type { CountedMaintenance } from './countedMaintenance.ts'
import type { ResourceStoreCatalog } from './resourceLedger.ts'
import { validateMiningWork } from './resourceSaveLocation.ts'

const source = 'source:landing:mineral:01'
function setup(projects: ResourceStoreCatalog = {}, maintenance: CountedMaintenance = {}) {
  let raw: string | null = null, failedWrite = false
  const persistence = { getItem: () => raw, setItem: (_key: string, value: string) => {
    if (failedWrite) throw Error('Synthetic save failure')
    raw = value
  } }
  const initial = createTopDownState('exterior', true)
  const world: TopDownState = { ...initial, selectedId: storage, entities: initial.entities.map(entity =>
    entity.id === PLAYER_ID ? { ...entity, anchor: { frame: 'ship:scout', point: point2(.5, 4.25) } } : entity) }
  const storeDefinitions = { ...SCOUT_RESOURCE_STORES, ...projects }
  const session = new ResourceSession(persistence, world, storeDefinitions, undefined, () => 0, { expectedSave: null, wholeCargo: true }, maintenance)
  assert.equal(session.error, '')
  const extract = (grams: number, id?: string) => session.transfer({
    revision: session.snapshot.revision, resourceId: 'mineral', grams,
    from: { kind: 'source', id: source }, to: id ? { kind: 'store', id } : { kind: 'player' },
  })
  return { session, extract, persistence, world, storeDefinitions, failWrites: () => { failedWrite = true } }
}

test('whole mineral fits the trusted player stack/weight limits without consuming an extra source unit', () => {
  const { session, extract, persistence } = setup()
  assert.equal(extract(5_000), true)
  const usage = () => resourceInventoryUsage(session.snapshot.inventory, RESOURCE_CATALOG, session.itemCatalog)
  assert.deepEqual(usage(), { grams: 5_000, slots: 1 })
  assert.equal(extract(1_000), true)
  assert.deepEqual(usage(), { grams: 6_000, slots: 2 })
  assert.equal(extract(4_000), true)
  const before = persistence.getItem()
  assert.equal(extract(500), false)
  assert.equal(extract(1_000), false)
  assert.equal(persistence.getItem(), before)
  assert.equal(session.snapshot.sources[source]!.remainingCount, 50)
  assert.throws(() => validateMiningWork({ 'source:landing:biology:01': 480 }, session.snapshot.sources), /Invalid mining work/)
})

test('general storage shares its exact capacity with stable gear and checks current reach and revision', () => {
  const { session, extract, persistence, world } = setup()
  const access = new ResourceContainerInteraction(session)
  assert.equal(access.transferCargo('deposit', { itemId: 'mineral', count: 1 }, session.snapshot.revision), false)
  assert.equal(extract(50_000, storage), true)
  assert.equal(access.open(world), true)
  const installed = session.snapshot.inventory.equipment!.instances.find(g => g.location.kind === 'installed')!
  assert.equal(session.changeEquipment({ kind: 'move', id: installed.id, from: installed.location, to: { kind: 'inventory' } }, session.snapshot.revision), true)
  const revision = session.snapshot.revision, bytes = persistence.getItem()
  assert.equal(access.transferCargo('deposit', { instanceId: installed.id }, revision), false)
  assert.equal(persistence.getItem(), bytes)
  assert.equal(access.transferCargo('withdraw', { itemId: 'mineral', count: 1 }, revision), true)
  assert.equal(access.transferCargo('deposit', { instanceId: installed.id }, revision), false)
  assert.equal(access.transferCargo('deposit', { instanceId: installed.id }, session.snapshot.revision), true)
  const restored = new ResourceSession(persistence, createTopDownState('exterior', true), undefined, undefined, () => 0)
  assert.equal(restored.error, '')
  assert.deepEqual(restored.snapshot.inventory.equipment?.instances.find(g => g.id === installed.id),
    { ...installed, location: { kind: 'module-storage' } })
  assert.equal(restored.snapshot.stores[storage]!.items?.mineral, 49)
  assert.equal(restored.payload().storeGrams, 49_500)
})

test('existing Core buffer keeps its gram-based rates while player cargo refuses fractional debits and returns', () => {
  const { session, extract, persistence } = setup()
  assert.equal(extract(2_000), true)
  const before = persistence.getItem()
  assert.equal(session.depositCoreFuel('mineral', 500, session.snapshot.revision), false)
  assert.equal(persistence.getItem(), before)
  assert.equal(session.depositCoreFuel('mineral', 1000, session.snapshot.revision), true)
  assert.equal(session.snapshot.stores[SCOUT_CORE_FUEL_ID]!.quantities.mineral, 1000)
  assert.equal(session.snapshot.inventory.items.mineral, 1)
  const physical = session.payload().storeGrams
  assert.equal(physical, 1000)
  assert.equal(CORE_YIELD_J.mineral, 500)
  assert.equal(session.withdrawCoreFuel('mineral', 1000, session.snapshot.revision), true)
  assert.equal(session.snapshot.inventory.items.mineral, 2)
})

test('existing Fabricator turns a whole mineral into one manufactured item that can move through storage', () => {
  const { session, extract, world } = setup()
  assert.equal(extract(1_000), true)
  assert.equal(session.depositFabricatorInput('mineral', 1_000, session.snapshot.revision), true)
  assert.equal(session.startFabricator(FABRICATOR_RECIPE_ID, session.snapshot.revision), true)
  for (let i = 0; i < FABRICATOR_TICKS; i++) session.advance(stepTopDown(session.world, [0, 0]))
  const tray = session.snapshot.fabricator.tray
  assert.ok(tray, session.error || session.feedback)
  assert.equal(session.claimFabricator(tray.jobId, session.snapshot.revision), true)
  const access = new ResourceContainerInteraction(session)
  assert.equal(access.open({ ...world, tick: session.world.tick }), true)
  assert.equal(access.transferCargo('deposit', { itemId: MARKER_KIT_ID, count: 1 }, session.snapshot.revision), true)
  assert.equal(session.snapshot.inventory.items[MARKER_KIT_ID], undefined)
  assert.equal(session.snapshot.stores[storage]!.items?.[MARKER_KIT_ID], 1)
  assert.equal(access.transferCargo('withdraw', { itemId: MARKER_KIT_ID, count: 1 }, session.snapshot.revision), true)
  assert.equal(session.snapshot.inventory.items[MARKER_KIT_ID], 1)
  assert.equal(session.snapshot.fabricator.claimed, 1)
})


test('manual construction contributions reserve only carried whole items in a reachable placeholder', () => {
  const id = 'scout:test-placeholder'
  const projects = { [id]: { shipId: 'ship:scout', capacityGrams: 2500, capacitySlots: 2,
    constructionRequirements: { mineral: 2, biomass: 1 } } }
  const { session, extract, persistence, world, storeDefinitions, failWrites } = setup(projects)
  const cabinet = world.entities.find(entity => entity.id === storage)!
  session.world = { ...world, entities: [...world.entities, { ...cabinet, id, footprint: undefined }] }
  assert.ok(extract(4000))
  assert.ok(session.transfer({ revision: session.snapshot.revision, resourceId: 'biomass', grams: 500,
    from: { kind: 'source', id: 'source:landing:biology:01' }, to: { kind: 'player' } }))
  assert.ok(session.deposit('mineral', 1000, session.snapshot.revision))
  const initial = persistence.getItem()
  const revision = session.snapshot.revision
  const shipMass = session.payload().shipGrams
  assert.equal(session.contributeConstruction(id, 'mineral', 0.5, revision), false)
  assert.equal(session.contributeConstruction(id, 'mineral', 3, revision), false)
  assert.equal(session.contributeConstruction(id, 'mineral', 1, revision - 1), false)
  assert.equal(session.transfer({ revision, resourceId: 'mineral', grams: 1000,
    from: { kind: 'store', id: storage }, to: { kind: 'store', id } }), false)
  assert.equal(persistence.getItem(), initial)

  assert.ok(session.contributeConstruction(id, 'mineral', 1, revision), session.feedback || session.error)
  assert.deepEqual(session.constructionRemaining(id), { mineral: 1, biomass: 1 })
  assert.equal(session.payload().shipGrams, shipMass)
  const contributed = persistence.getItem()
  const reloaded = new ResourceSession(persistence, session.world, storeDefinitions, undefined, () => 0)
  assert.equal(reloaded.error, '')
  assert.deepEqual(reloaded.constructionRemaining(id), { mineral: 1, biomass: 1 })
  assert.equal(reloaded.snapshot.stores[storage]!.items?.mineral, 1)
  const afterReload = persistence.getItem()
  assert.equal(session.contributeConstruction(id, 'mineral', 2, session.snapshot.revision), false)
  assert.match(session.feedback, /capacity|exceeds/i)
  assert.equal(persistence.getItem(), afterReload)

  const near = session.world
  session.world = { ...near, player: { ...near.player, mode: 'seated' } }
  assert.equal(session.contributeConstruction(id, 'biomass', 1, session.snapshot.revision), false)
  assert.equal(persistence.getItem(), contributed)
  session.world = near
  assert.ok(session.contributeConstruction(id, 'biomass', 1, session.snapshot.revision))
  assert.deepEqual(session.constructionRemaining(id), { mineral: 1 })
  const beforeFailure = persistence.getItem()
  failWrites()
  assert.equal(session.contributeConstruction(id, 'mineral', 1, session.snapshot.revision), false)
  assert.equal(persistence.getItem(), beforeFailure)
  assert.equal(session.snapshot.inventory.items.mineral, 2)
  assert.deepEqual(session.constructionRemaining(id), { mineral: 1 })
  assert.equal(session.payload().shipGrams, shipMass)

  let bytes = beforeFailure
  const recovered = new ResourceSession({
    getItem: () => bytes,
    setItem: (_key, value) => { bytes = value },
  }, near, storeDefinitions, undefined, () => 0)
  assert.equal(recovered.error, '')
  assert.ok(recovered.contributeConstruction(id, 'mineral', 1, recovered.snapshot.revision))
  assert.deepEqual(recovered.constructionRemaining(id), {})
  assert.equal(recovered.payload().shipGrams, shipMass)
})


test('counted repair reserves an authored item count without changing exact HP, power or custody', () => {
  const maintenance = { repair: { id: 'test-repair', itemId: 'mineral', hpPerItem: '1/4' } }
  const { session, extract, persistence, world, storeDefinitions } = setup({}, maintenance)
  const anchor = { frame: 'ship:scout' as const, point: point2(.8, 1.1) }
  const near = { ...world, entities: world.entities.map(entity => entity.id === PLAYER_ID ? { ...entity, anchor } : entity) }
  session.world = near
  assert.ok(extract(3000))
  const seed = JSON.parse(persistence.getItem()!)
  const suit = seed.inventory.equipment.instances[0]
  suit.remaining = '1999/2'
  suit.location = { kind: 'inventory' }
  let bytes = JSON.stringify(seed), fail = false
  const storage = { getItem: () => bytes, setItem: (_key: string, value: string) => { if (fail) throw Error('quota'); bytes = value } }
  const open = () => new ResourceSession(storage, near, storeDefinitions, undefined, () => 0, undefined, maintenance)
  const repair = open()
  const original = bytes, charge = repair.snapshot.core.spentJ60, shipMass = repair.payload().shipGrams
  assert.equal(repair.startSuitRepair(suit.id, '1/2', repair.snapshot.revision - 1), false)
  assert.equal(bytes, original)
  fail = true
  assert.equal(repair.startSuitRepair(suit.id, '1/2', repair.snapshot.revision), false)
  assert.equal(bytes, original)

  fail = false
  const funded = open()
  assert.ok(funded.startSuitRepair(suit.id, '1/2', funded.snapshot.revision))
  assert.equal(funded.snapshot.inventory.items.mineral, 1)
  assert.equal(funded.payload().shipGrams, shipMass)
  const restored = open()
  assert.equal(restored.error, '')
  assert.equal(restored.snapshot.bench.job?.repair?.materialRecipeId, 'test-repair')
  restored.advance(stepTopDown(restored.world, [0, 0]))
  restored.advance(stepTopDown(restored.world, [0, 0]))
  assert.equal(restored.snapshot.core.spentJ60 - charge, 3000)
  assert.equal(restored.payload().shipGrams, shipMass - 2000)
  const tray = restored.snapshot.bench.tray!
  assert.ok(restored.claimBench(tray.jobId, restored.snapshot.revision))
  assert.deepEqual(restored.snapshot.inventory.equipment!.instances[0], { ...suit, remaining: '1000/1' })
  assert.ok(open().snapshot.bench.repairs?.[0]?.claimed)
})

test('authorized tool recipes spend carried counts once and accelerate a previously started cycle', () => {
  const maintenance = { toolUpgrades: [{ id: 'test-tool', ingredients: { mineral: 2 }, workUnitsPerTick: 32 }] }
  const { session, extract, persistence, world, storeDefinitions } = setup({}, maintenance)
  assert.ok(extract(2000))
  const at = (frame: 'ship:scout' | 'planet:fixture', x: number, y: number) => {
    session.world = { ...session.world, entities: session.world.entities.map(entity => entity.id === PLAYER_ID
      ? { ...entity, anchor: { frame, point: point2(x, y) } } : entity) }
  }
  at('planet:fixture', -7.1, 0)
  session.toggleTool()
  session.start(source)
  for (let i = 0; i < 20; i++) session.advance(stepTopDown(session.world, [0, 0]))
  session.cancel()
  assert.equal(session.snapshot.miningWork[source], 320)
  const before = persistence.getItem()
  assert.equal(session.upgradeGatheringTool('test-tool', session.snapshot.revision), false)
  assert.equal(persistence.getItem(), before)
  at('ship:scout', .8, 1.1)
  assert.equal(session.upgradeGatheringTool('wrong-recipe', session.snapshot.revision), false)
  assert.equal(session.upgradeGatheringTool('test-tool', session.snapshot.revision - 1), false)
  assert.ok(session.upgradeGatheringTool('test-tool', session.snapshot.revision))
  assert.equal(session.snapshot.inventory.items.mineral, undefined)
  assert.equal(session.upgradeGatheringTool('test-tool', session.snapshot.revision), false)
  const restored = new ResourceSession(persistence, world, storeDefinitions, undefined, () => 0, undefined, maintenance)
  assert.equal(restored.error, '')
  assert.equal(restored.miningWorkUnits, 32)
  assert.equal(restored.snapshot.miningWork[source], 320)
  at('planet:fixture', -7.1, 0)
  session.start(source)
  for (let i = 0; i < 19; i++) session.advance(stepTopDown(session.world, [0, 0]))
  assert.equal(session.snapshot.inventory.items.mineral, undefined)
  session.advance(stepTopDown(session.world, [0, 0]))
  assert.equal(session.snapshot.inventory.items.mineral, 1)
  assert.equal(session.snapshot.sources[source]!.remainingCount, 57)
})
