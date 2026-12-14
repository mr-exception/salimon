import assert from 'node:assert/strict'
import test from 'node:test'
import { InventoryLedger, ItemCatalog, usage, type Location } from './itemInventory/ledger.ts'
import { inspectLegacyFixture } from './itemInventory/legacyPreflight.ts'

const ore = { id: 'fixture:ore', unitGrams: 900, stackLimit: 2, unique: false }
const suit = { id: 'fixture:suit', unitGrams: 500, stackLimit: 1, unique: true }
const catalog = new ItemCatalog([ore, suit])
const instance = { id: 'suit-1', itemId: suit.id, condition: '3/2' }
const location = (id: string, grams = 10_000, slots = 12): Location => ({
  id, capacity: { grams, slots }, depositors: ['pilot'], withdrawers: ['pilot'], counts: [], instances: [],
})
const transfer = { source: 'player', destination: 'storage', revision: 0n, selection: { itemId: ore.id, count: 1 } }

test('catalog and contents reject invalid counts, masses, stack limits and instances', () => {
  for (const patch of [{ unitGrams: 0 }, { unitGrams: 1.25 }, { stackLimit: 0 }, { yieldJoules: Infinity }]) {
    assert.throws(() => new ItemCatalog([{ ...ore, ...patch }]))
  }
  assert.throws(() => new ItemCatalog([ore, ore]), /identity/)
  assert.throws(() => new ItemCatalog([{ ...suit, stackLimit: 2 }]), /cannot stack/)
  for (const count of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => usage(catalog, { counts: [{ itemId: ore.id, count }], instances: [] }))
  }
  assert.throws(() => usage(catalog, { counts: [{ itemId: suit.id, count: 1 }], instances: [] }), /stackable/)
  assert.throws(() => usage(catalog, { counts: [], instances: [{ ...instance, condition: '-1/1' }] }), /instance/)
  const giant = { ...ore, unitGrams: Number.MAX_SAFE_INTEGER }
  assert.equal(usage(new ItemCatalog([giant]), { counts: [{ itemId: ore.id, count: 3 }], instances: [] }).grams,
    BigInt(Number.MAX_SAFE_INTEGER) * 3n)
})

test('partial stacks reuse slots, exact limits work, next unit cannot silently move', () => {
  const player = { ...location('player'), counts: [{ itemId: ore.id, count: 3 }] }
  const storage = { ...location('storage', 1800, 1), counts: [{ itemId: ore.id, count: 1 }] }
  const ledger = new InventoryLedger(catalog, [player, storage])
  assert.equal(ledger.transfer('pilot', transfer), 1n)
  const saved = ledger.snapshot()
  assert.deepEqual(saved.locations.map(entry => usage(catalog, entry)), [
    { grams: 1800n, slots: 1n }, { grams: 1800n, slots: 1n },
  ])
  assert.throws(() => ledger.transfer('pilot', { ...transfer, revision: 1n }), /Capacity/)
  assert.deepEqual(ledger.snapshot(), saved)
  for (const [grams, slots] of [[899, 2], [10_000, 0]]) {
    const full = new InventoryLedger(catalog, [player, location('storage', grams, slots)])
    const before = full.snapshot()
    assert.throws(() => full.transfer('pilot', transfer), /Capacity/)
    assert.deepEqual(full.snapshot(), before)
  }
})

test('unique identity and condition survive transfer; inputs and snapshots do not alias authority', () => {
  const player = { ...location('player'), instances: [{ ...instance }] }
  const storage = location('storage')
  assert.throws(() => new InventoryLedger(catalog, [player, { ...storage, instances: [instance] }]), /Duplicate/)
  const ledger = new InventoryLedger(catalog, [player, storage])
  player.instances[0]!.condition = '0/1'
  ledger.snapshot().locations[0]!.instances.length = 0
  ledger.transfer('pilot', { ...transfer, selection: { instanceId: instance.id } })
  assert.deepEqual(ledger.snapshot().locations.map(entry => entry.instances), [[], [instance]])
  assert.throws(() => ledger.transfer('pilot', { ...transfer, revision: 1n, selection: { instanceId: instance.id } }), /unavailable/)
})

test('both permissions are required; competing and replayed commands cannot double debit', async () => {
  const player = { ...location('player'), counts: [{ itemId: ore.id, count: 1 }] }
  const storage = location('storage')
  for (const entries of [[{ ...player, withdrawers: [] }, storage], [player, { ...storage, depositors: [] }]]) {
    const denied = new InventoryLedger(catalog, entries)
    const before = denied.snapshot()
    assert.throws(() => denied.transfer('pilot', transfer), /denied/)
    assert.deepEqual(denied.snapshot(), before)
  }
  const ledger = new InventoryLedger(catalog, [player, storage])
  const contenders = await Promise.allSettled([transfer, transfer].map(request =>
    Promise.resolve().then(() => ledger.transfer('pilot', request))))
  assert.deepEqual(contenders.map(result => result.status), ['fulfilled', 'rejected'])
  const saved = ledger.snapshot()
  assert.equal(saved.revision, 1n)
  assert.deepEqual(saved.locations.map(entry => entry.counts), [[], [{ itemId: ore.id, count: 1 }]])
  assert.throws(() => ledger.transfer('pilot', transfer), /Stale/)
  assert.deepEqual(ledger.snapshot(), saved)
})

const fixture = (grams: string, activeConversion = false) => new TextEncoder().encode(JSON.stringify({
  format: 'r1-preflight-fixture', activeConversion, balances: [{ itemId: ore.id, grams }],
}))

test('synthetic preflight preserves original bytes and reports exact, residual and sub-unit balances', () => {
  for (const [grams, quotient, residual] of [
    [1800n, 2n, 0n], [2350n, 2n, 550n], [899n, 0n, 899n], [0n, 0n, 0n],
    [9000000000000000550n, 10000000000000000n, 550n],
  ]) {
    const bytes = fixture(grams.toString())
    const original = bytes.slice()
    const expected = {
      balances: [{ itemId: ore.id, originalGrams: grams, quotient, residualGrams: residual }],
      activeConversionUnresolved: false, unresolved: residual !== 0n,
    }
    assert.deepEqual(inspectLegacyFixture(bytes, catalog), expected)
    assert.equal(quotient * BigInt(ore.unitGrams) + residual, grams)
    assert.throws(() => inspectLegacyFixture(bytes.subarray(0, bytes.length - 1), catalog))
    assert.deepEqual(inspectLegacyFixture(bytes, catalog), expected)
    assert.deepEqual(bytes, original)
  }
  assert.throws(() => inspectLegacyFixture(new TextEncoder().encode('{"version":19}'), catalog), /Unsupported/)
})

test('synthetic preflight rejects numeric tokens and noncanonical gram strings without changing bytes', () => {
  for (const token of ['900.00000000000000001', '900', '9007199254740993', 'null']) {
    // Keep the original token in the JSON. JSON.stringify would round it
    // before the diagnostic receives the fixture.
    const raw = `{"format":"r1-preflight-fixture","activeConversion":false,"balances":[{"itemId":"${ore.id}","grams":${token}}]}`
    const bytes = new TextEncoder().encode(raw)
    assert.throws(() => inspectLegacyFixture(bytes, catalog), /canonical nonnegative integer string/)
    assert.equal(new TextDecoder().decode(bytes), raw)
  }
  for (const grams of ['', '0900', '+900', '-0', '-900', '900.0', '9e2', ' 900', '900\n']) {
    assert.throws(() => inspectLegacyFixture(fixture(grams), catalog), /canonical nonnegative integer string/)
  }
})

test('active conversion is unresolved even when the synthetic balance is divisible', () => {
  const bytes = fixture('1800', true)
  const before = bytes.slice()
  const report = inspectLegacyFixture(bytes, catalog)
  assert.equal(report.activeConversionUnresolved, true)
  assert.equal(report.unresolved, true)
  assert.deepEqual(bytes, before)
})
