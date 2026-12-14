import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { MongoClient } from 'mongodb'
import { ItemCatalog, usage, type Location } from '../../../client/src/itemInventory/ledger.ts'
import { seedInventory, transferInventory } from './fixture.mts'

const ore = { id: 'fixture:ore', unitGrams: 900, stackLimit: 2, unique: false }
const suit = { id: 'fixture:suit', unitGrams: 500, stackLimit: 1, unique: true }
const instance = { id: 'suit-1', itemId: suit.id, condition: '3/2' }
const catalog = [ore, suit]
const player: Location = {
  id: 'player', capacity: { grams: 3200, slots: 3 }, depositors: ['pilot'], withdrawers: ['pilot'],
  counts: [{ itemId: ore.id, count: 3 }], instances: [instance],
}
const storage: Location = {
  id: 'storage', capacity: { grams: 1400, slots: 2 }, depositors: ['pilot'], withdrawers: ['pilot'],
  counts: [], instances: [],
}
const request = { source: 'player', destination: 'storage', revision: 0n, selection: { itemId: ore.id, count: 1 } }

async function fixture(t: TestContext) {
  const uri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const address = new URL(uri)
  if (address.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname)) {
    throw new Error('Inventory fixture requires loopback MongoDB')
  }
  const options = { serverSelectionTimeoutMS: 1000, directConnection: true, readConcern: { level: 'majority' } } as const
  const first = new MongoClient(uri, options), second = new MongoClient(uri, options)
  const name = 'salimon_inventory_fixture_' + randomUUID().replaceAll('-', '')
  const db = first.db(name), independent = second.db(name)
  t.after(async () => {
    try { await db.dropDatabase() } finally { await Promise.all([first.close(), second.close()]) }
  })
  const hello = await db.command({ hello: 1 })
  assert.ok(hello.setName && hello.isWritablePrimary)
  await seedInventory(db, catalog, [player, storage])
  const rows = () => independent.collection<Location>('locations').find().sort({ _id: 1 }).toArray()
  const revision = async () => (await independent.collection('authority').findOne({}))?.revision
  return { db, independent, rows, revision }
}

test('independent writers cannot double-debit a shared revision; unique condition and exact mass survive', async t => {
  const { db, independent, rows, revision } = await fixture(t)
  const results = await Promise.allSettled([
    transferInventory(db, 'pilot', request),
    transferInventory(independent, 'pilot', request),
  ])
  const committed = results.filter(result => result.status === 'fulfilled')
  assert.deepEqual(committed, [{ status: 'fulfilled', value: 1n }])
  for (const result of results) if (result.status === 'rejected') assert.match(String(result.reason), /Stale/)
  assert.equal(await revision(), '1')
  assert.deepEqual((await rows()).map(location => location.counts[0]?.count), [2, 1])
  await assert.rejects(transferInventory(independent, 'pilot', request), /Stale/)
  await transferInventory(independent, 'pilot', { ...request, revision: 1n, selection: { instanceId: instance.id } })
  const after = await rows()
  assert.deepEqual(after.map(location => location.instances), [[], [instance]])
  assert.deepEqual(after.map(location => usage(new ItemCatalog(catalog), location).grams), [1800n, 1400n])
  assert.equal(await revision(), '2')
  await assert.rejects(transferInventory(db, 'pilot', { ...request, revision: 2n }), /Capacity/)
  assert.deepEqual(await rows(), after)
  assert.equal(await revision(), '2')
})

test('transfer rechecks persisted permissions and aborts revision and source debit on destination write failure', async t => {
  const { db, independent, rows, revision } = await fixture(t)
  const before = await rows()
  await assert.rejects(transferInventory(independent, 'guest', request), /denied/)
  // Change the published destination policy on the other connection. The
  // next operation must read the current row rather than cached permissions.
  const destination = db.collection('locations')
  await destination.updateOne({ id: 'storage' }, { $set: { depositors: [] } })
  await assert.rejects(transferInventory(independent, 'pilot', request), /denied/)
  await destination.updateOne({ id: 'storage' }, { $set: { depositors: ['pilot'] } })
  assert.deepEqual(await rows(), before)
  assert.equal(await revision(), '0')

  // Reject the second write at the database, after the fence and source
  // debit were written in the transaction, independently of ledger capacity.
  await db.command({ collMod: 'locations', validator: { $or: [{ id: 'player' }, { counts: { $size: 0 } }] } })
  await assert.rejects(transferInventory(independent, 'pilot', request), { code: 121 })
  assert.deepEqual(await rows(), before)
  assert.equal(await revision(), '0')
  await db.command({ collMod: 'locations', validator: {} })
  assert.equal(await transferInventory(independent, 'pilot', request), 1n)
})
