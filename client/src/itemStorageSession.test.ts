import assert from 'node:assert/strict'
import test from 'node:test'
import { openItemStorage } from './itemInventory/storageSession.ts'
import type { Location } from './itemInventory/ledger.ts'

function fixture() {
  let raw: string | null = null
  let fail = false
  const auth = { depositors: ['pilot'], withdrawers: ['pilot'] }
  const locations: Location[] = [
    { ...auth, id: 'player', capacity: { grams: 3000, slots: 2 }, counts: [{ itemId: 'mineral', count: 2 }],
      instances: [{ id: 'suit', itemId: 'suit:basic', condition: '3/2' }] },
    { ...auth, id: 'cabinet', capacity: { grams: 2000, slots: 2 }, counts: [], instances: [] },
  ]
  const open = (catalogId = 'fixture-v1', unitGrams = 1000) => openItemStorage({
    catalogId, locations, definitions: [
      { id: 'mineral', unitGrams, stackLimit: 2, unique: false },
      { id: 'suit:basic', unitGrams: 1000, stackLimit: 1, unique: true },
    ], store: {
      read: () => raw, write: value => { if (fail) throw Error('Synthetic write failed'); raw = value },
      exclusive: async action => action(),
    },
  })
  return { open, read: () => raw, fail: () => { fail = true } }
}

test('fresh whole items and unique identities survive one atomic transfer and reload', async () => {
  const { open } = fixture()
  const a = open(), b = open()
  await a.transfer('pilot', 'player', 'cabinet', { itemId: 'mineral', count: 1 }, 0)
  await assert.rejects(b.transfer('pilot', 'player', 'cabinet', { itemId: 'mineral', count: 1 }, 0), /Stale/)
  await b.transfer('pilot', 'player', 'cabinet', { instanceId: 'suit' }, 1)
  const reopened = open().snapshot()
  assert.equal(reopened.revision, 2)
  assert.deepEqual(reopened.locations.map(side => side.counts), [[{ itemId: 'mineral', count: 1 }], [{ itemId: 'mineral', count: 1 }]])
  assert.deepEqual(reopened.locations[1]!.instances, [{ id: 'suit', itemId: 'suit:basic', condition: '3/2' }])
  assert.throws(() => open('fixture-v2').snapshot(), /catalog or storage policy changed/)
})

test('capacity, permission and persistence failures do not publish any inventory change', async () => {
  const { open, read, fail } = fixture()
  const session = open()
  await assert.rejects(session.transfer('guest', 'player', 'cabinet', { instanceId: 'suit' }, 0), /denied/)
  assert.equal(read(), null)
  await session.transfer('pilot', 'player', 'cabinet', { itemId: 'mineral', count: 2 }, 0)
  const before = session.snapshot()
  const bytes = read()
  await assert.rejects(session.transfer('pilot', 'player', 'cabinet', { instanceId: 'suit' }, 1), /Capacity/)
  assert.equal(read(), bytes)
  fail()
  await assert.rejects(session.transfer('pilot', 'cabinet', 'player', { itemId: 'mineral', count: 1 }, 1), /write failed/)
  assert.deepEqual(open().snapshot(), before)
  assert.equal(read(), bytes)
})

test('catalog admission and commit-time access reject without writing', async () => {
  const { open, read } = fixture()
  assert.throws(() => open('fixture-v1', 0), /Invalid integer/)
  const session = open()
  const command = { itemId: 'mineral', count: 1 }
  await assert.rejects(session.transfer('pilot', 'player', 'cabinet', command, 0, () => {
    throw Error('Access ended before commit')
  }), /Access ended/)
  assert.equal(read(), null)
  await session.transfer('pilot', 'player', 'cabinet', command, 0)
  const exact = read()
  assert.throws(() => open('fixture-v1', 900).snapshot(), /catalog or storage policy changed/)
  assert.equal(read(), exact)
})
