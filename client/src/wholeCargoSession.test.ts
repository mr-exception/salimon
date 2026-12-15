import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ResourceContainerInteraction } from './resourceContainerInteraction.ts'
import { ResourceSession } from './resourceSession.ts'
import { SCOUT_RESOURCE_CONTAINER_ID as storage } from './scoutResourceContainer.ts'
import { SCOUT_CORE_FUEL_ID, CORE_YIELD_J } from './scoutEnergyCore.ts'
import { createTopDownState, PLAYER_ID, stepTopDown, type TopDownState } from './topDownRuntime.ts'
import { point2 } from './topDownFrames.ts'
import { resourceInventoryUsage } from './resourceInventory.ts'
import { RESOURCE_CATALOG } from './resourceCatalog.ts'
import { FABRICATOR_RECIPE_ID, FABRICATOR_TICKS, MARKER_KIT_ID } from './scoutFabricator.ts'
import { validateMiningWork } from './resourceSaveLocation.ts'

const source = 'source:landing:mineral:01'
function setup() {
  let raw: string | null = null
  const persistence = { getItem: () => raw, setItem: (_key: string, value: string) => { raw = value } }
  const initial = createTopDownState('exterior', true)
  const world: TopDownState = { ...initial, selectedId: storage, entities: initial.entities.map(entity =>
    entity.id === PLAYER_ID ? { ...entity, anchor: { frame: 'ship:scout', point: point2(.5, 4.25) } } : entity) }
  const session = new ResourceSession(persistence, world, undefined, undefined, () => 0, { expectedSave: null, wholeCargo: true })
  assert.equal(session.error, '')
  const extract = (grams: number, id?: string) => session.transfer({
    revision: session.snapshot.revision, resourceId: 'mineral', grams,
    from: { kind: 'source', id: source }, to: id ? { kind: 'store', id } : { kind: 'player' },
  })
  return { session, extract, persistence, world }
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
  assert.equal(session.snapshot.sources[source]!.remainingGrams, 50_000)
  assert.throws(() => validateMiningWork({ 'source:landing:biology:01': 480 }, session.snapshot.sources, session.itemCatalog), /Invalid mining work/)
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
