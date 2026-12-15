import assert from 'node:assert/strict'
import test from 'node:test'
import { ItemCatalog, type ItemDefinition } from './itemInventory/ledger.ts'
import { matchesLegacyInventorySource, planLegacyInventory } from './itemInventory/migrationPlan.ts'
import { FABRICATOR_INPUT_ID, FABRICATOR_RECIPE_ID } from './scoutFabricator.ts'
import { ResourceSession } from './resourceSession.ts'
import { createTopDownState } from './topDownRuntime.ts'

const mineral: ItemDefinition = { id: 'mineral', unitGrams: 900, stackLimit: 1, unique: false, yieldJoules: 450_000 }
const biomass: ItemDefinition = { id: 'biomass', unitGrams: 500, stackLimit: 10, unique: false, yieldJoules: 1_000_000 }
const gear: ItemDefinition[] = [
  { id: 'suit:basic', unitGrams: 3000, stackLimit: 1, unique: true },
  { id: 'module:temperature:t1', unitGrams: 500, stackLimit: 1, unique: true },
]
const catalog = new ItemCatalog([mineral, biomass, ...gear])
const mineralSource = 'source:landing:mineral:01'
const world = () => createTopDownState('interior', true)

function fixture() {
  const storage = {
    raw: null as string | null,
    getItem() { return this.raw },
    setItem(_key: string, value: string) { this.raw = value },
  }
  const session = new ResourceSession(storage, world(), undefined, undefined, () => 0)
  const collect = (grams: number) => {
    assert.ok(session.transfer({
      revision: session.snapshot.revision, from: { kind: 'source', id: mineralSource }, to: { kind: 'player' },
      grams, resourceId: 'mineral',
    }))
  }
  const raw = () => {
    assert.ok(storage.raw)
    return storage.raw
  }
  return { session, collect, raw }
}

test('real v19 save produces separate exact stock projections and retains the source bytes and revision', () => {
  const { session, collect, raw } = fixture()
  collect(2700)
  assert.ok(session.transfer({
    revision: session.snapshot.revision, from: { kind: 'player' }, to: { kind: 'store', id: 'scout:storage' },
    resourceId: 'mineral', grams: 350,
  }))
  const input = raw()
  const plan = planLegacyInventory(input, world(), catalog, 12)
  assert.equal(plan.source.original, input)
  assert.equal(plan.source.revision, session.snapshot.revision)
  assert.deepEqual(planLegacyInventory(input, world(), catalog, 12), plan)
  assert.equal(raw(), input)

  const [player] = plan.locations
  assert.equal(player!.grams, 2350n)
  assert.equal(player!.wholeItemSlots, 2n)
  assert.deepEqual(player!.balances[0], {
    material: 'mineral', originalGrams: 2350n, projection: { unitGrams: 900n, stackLimit: 1n, wholeUnits: 2n, remainderGrams: 550n },
  })
  const cabinet = plan.locations.find(location => location.id === 'scout:storage')!
  assert.equal(cabinet.shipId, 'ship:scout')
  assert.equal(cabinet.grams, 350n)
  assert.equal(cabinet.balances[0]?.projection?.wholeUnits, 0n)
  assert.ok(plan.blockers.some(issue => issue.reason === 'remainder' && issue.id === 'scout:storage'))
  assert.equal(plan.locations.find(location => location.id === mineralSource)?.grams, 57_300n)
  assert.deepEqual(plan.legacy.inventory.equipment, session.snapshot.inventory.equipment)
  assert.ok(matchesLegacyInventorySource(plan, input, session.snapshot.revision))
  assert.ok(!matchesLegacyInventorySource(plan, input + '\n', session.snapshot.revision))
  assert.ok(!matchesLegacyInventorySource(plan, input, session.snapshot.revision + 1))
  collect(1)
  assert.ok(!matchesLegacyInventorySource(plan, raw(), session.snapshot.revision))
})

test('stocked storage without a slot contract, too many stacks, and six fuel items are explicit blockers', () => {
  const { session, collect, raw } = fixture()
  collect(7200)
  assert.ok(session.transfer({
    revision: session.snapshot.revision, from: { kind: 'player' }, to: { kind: 'store', id: 'scout:storage' },
    resourceId: 'mineral', grams: 1800,
  }))
  assert.ok(session.depositCoreFuel('mineral', 5400, session.snapshot.revision))
  const original = raw()
  assert.ok(planLegacyInventory(original, world(), catalog).blockers.some(issue => issue.reason === 'storage-slots-unset'))
  const plan = planLegacyInventory(original, world(), catalog, 1)
  for (const id of ['scout:storage', 'scout:core:fuel']) {
    assert.ok(plan.blockers.some(issue => issue.reason === 'slot-capacity' && issue.id === id))
  }
  assert.equal(plan.locations.find(location => location.id === 'scout:core:fuel')?.wholeItemSlots, 6n)
  assert.equal(raw(), original)
  assert.throws(() => planLegacyInventory(original, world(), catalog, -1), /Invalid integer/)
})

test('pending legacy Core work blocks cutover; the next committed tick preserves history and is a new source', () => {
  const { session, collect, raw } = fixture()
  collect(901)
  assert.ok(session.depositCoreFuel('mineral', 901, session.snapshot.revision))
  session.advance({ ...session.world, tick: session.world.tick + 2 }, { watts: 0 })
  const input = raw()
  const pending = planLegacyInventory(input, world(), catalog, 12)
  assert.equal(pending.legacy.core.conversionBudgetJ60, 20_000)
  assert.ok(pending.blockers.some(issue => issue.reason === 'core-in-progress'))
  assert.equal(raw(), input)
  session.advance({ ...session.world, tick: session.world.tick + 1 }, { watts: 0 })
  const newer = planLegacyInventory(raw(), world(), catalog, 12)
  assert.equal(newer.legacy.core.conversionBudgetJ60, 0)
  assert.equal(newer.legacy.core.reserveJ60 - pending.legacy.core.reserveJ60, 30_000)
  assert.deepEqual(newer.legacy.convertedGrams, { mineral: 1 })
  assert.equal(newer.locations.find(location => location.id === 'scout:core:fuel')?.grams, 900n)
  assert.ok(!newer.blockers.some(issue => issue.reason === 'core-in-progress'))
  assert.ok(!matchesLegacyInventorySource(pending, raw(), newer.source.revision))
})

test('uses the legacy decoder for v1 litres and rejects invalid ledgers', () => {
  const { collect, raw } = fixture()
  collect(2500)
  const old = JSON.parse(raw())
  old.version = 1
  old.catalogVersion = 'landing-resources:v1'
  old.inventory = { capacityGrams: 10_000, capacityLitres: 10, quantities: { mineral: 1 } }
  old.sources = {
    [mineralSource]: { id: mineralSource, resourceId: 'mineral', remainingLitres: 23 },
    'source:landing:biology:01': { id: 'source:landing:biology:01', resourceId: 'biomass', remainingLitres: 30 },
  }
  for (const key of ['deployedMarkers', 'bench', 'fabricator', 'convertedGrams', 'core', 'journal', 'stores',
    'itemDefinitions', 'survival', 'miningWork', 'sites', 'scout', 'hazards']) delete old[key]
  const bytes = JSON.stringify(old, null, 2)
  const plan = planLegacyInventory(bytes, world(), catalog)
  assert.equal(plan.source.original, bytes)
  assert.equal(plan.locations[0]!.balances[0]!.originalGrams, 2500n)
  assert.equal(plan.locations.find(location => location.id === mineralSource)?.grams, 57_500n)
  old.sources[mineralSource].remainingLitres = 24
  assert.throws(() => planLegacyInventory(JSON.stringify(old), world(), catalog), /Material conservation/)
})

test('unmapped stock remains exact and a nonfuel definition cannot project into the Core queue', () => {
  const { session, collect, raw } = fixture()
  collect(1800)
  assert.ok(session.depositCoreFuel('mineral', 900, session.snapshot.revision))
  const missing = planLegacyInventory(raw(), world(), new ItemCatalog([biomass, ...gear]))
  assert.ok(missing.blockers.some(issue => issue.reason === 'missing-item' && issue.scope === 'player'))
  assert.equal(missing.locations[0]!.grams, 900n)
  assert.equal(missing.locations[0]!.wholeItemSlots, null)
  const noYield = planLegacyInventory(raw(), world(), new ItemCatalog([{ ...mineral, yieldJoules: undefined }, biomass, ...gear]))
  assert.ok(noYield.blockers.some(issue => issue.reason === 'not-fuel' && issue.id === 'scout:core:fuel'))
  assert.equal(noYield.locations.find(location => location.id === 'scout:core:fuel')?.balances[0]?.projection, null)
})

test('pending Fabricator ingredients and reserved work remain in legacy custody', () => {
  const { session, collect, raw } = fixture()
  collect(1900)
  assert.ok(session.depositFabricatorInput('mineral', 1900, session.snapshot.revision))
  assert.ok(session.startFabricator(FABRICATOR_RECIPE_ID, session.snapshot.revision))
  const original = raw()
  const plan = planLegacyInventory(original, world(), catalog, 12)
  assert.deepEqual(plan.legacy.fabricator.job, session.snapshot.fabricator.job)
  assert.equal(plan.legacy.fabricator.job?.reservedGrams, 1000)
  assert.equal(plan.locations.find(location => location.id === FABRICATOR_INPUT_ID)?.grams, 900n)
  assert.ok(plan.blockers.some(issue => issue.reason === 'legacy-machine-stock' && issue.id === FABRICATOR_INPUT_ID))
  assert.ok(plan.blockers.some(issue => issue.reason === 'machine-work' && issue.id === FABRICATOR_INPUT_ID))
  assert.equal(raw(), original)
})
