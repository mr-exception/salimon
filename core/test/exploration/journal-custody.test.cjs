const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openFieldJournals } = require('../../dist/exploration/journal-custody')
const { shipTransaction } = require('../../dist/ship/ship-custody')
const { starterWorldPublication, supersededStarterPublications } = require('../../dist/world/catalog')
const { fixture } = require('../characters/fixture.cjs')

const mark = (id, name = 'Camp') => ({ id: 'mark:v1:' + id, landmarkId: null, provenance: 'personally-observed-estimate', name, note: '', position: [0, 1, 0] })
const visit = regionId => ({ regionId, position: [0, 1, 0] })
const a = { _id: 'run-a', accountId: 'account-a' }, b = { _id: 'run-b', accountId: 'account-b' }

async function custody(t) {
  const { db } = await fixture(t)
  await db.collection('characters').insertMany([a, b].map((run, index) => ({ ...run, actorId: 'actor-' + index, version: 1, status: 'alive' })))
  const journals = openFieldJournals(db, starterWorldPublication)
  const transact = work => db.client.withSession(session => session.withTransaction(() => work(session), shipTransaction))
  const records = db.collection('field_journals')
  return { db, journals, transact, records, read: run => transact(session => journals.read(run, session)) }
}

test('marks and visits persist apart from each other, and marking again updates one record', async t => {
  const { journals, transact, read, records } = await custody(t)
  assert.deepEqual(await read(a), { marks: { revision: 0, entries: [] }, visits: { revision: 0, entries: [] } })
  assert.equal(await records.countDocuments(), 0)
  assert.equal(await transact(session => journals.visit(a, 0, visit('one'), session)), 1)
  assert.equal(await transact(session => journals.keep(a, mark('x'), session)), 1)
  assert.equal(await transact(session => journals.keep(a, mark('x', 'Base'), session)), 2)
  const { marks, visits } = await read(a)
  assert.deepEqual([marks.revision, marks.entries], [2, [mark('x', 'Base')]])
  assert.deepEqual([visits.revision, visits.entries], [1, [visit('one')]])
})

test('stale, repeated, excessive and rolled back changes leave the journal as it was', async t => {
  const { journals, transact, read, records } = await custody(t)
  await transact(session => journals.visit(a, 0, visit('one'), session))
  await records.updateOne({ _id: a._id }, { $set: { 'marks.entries': Array.from({ length: 256 }, (_, index) => mark('old-' + index)) } })
  const before = await records.findOne({ _id: a._id })
  await assert.rejects(transact(session => journals.visit(a, 0, visit('two'), session)), /Stale/)
  await assert.rejects(transact(session => journals.visit(a, 1, visit('one'), session)), /same region/)
  await assert.rejects(transact(session => journals.keep(a, mark('new'), session)), /full/)
  await assert.rejects(transact(async session => {
    await journals.keep(a, mark('old-1', 'Lost'), session)
    throw Error('Outage')
  }), /Outage/)
  assert.deepEqual(await records.findOne({ _id: a._id }), before)
  assert.equal(await transact(session => journals.keep(a, mark('old-1', 'Kept'), session)), 1)
  assert.equal((await read(a)).marks.entries.length, 256)
})

test('no other account and no dead run can read or change a journal', async t => {
  const { db, journals, transact, records, read } = await custody(t)
  await transact(session => journals.keep(a, mark('secret'), session))
  const before = await records.findOne({ _id: a._id })
  for (const stranger of [{ ...a, accountId: b.accountId }, { ...b, accountId: a.accountId }]) {
    await assert.rejects(read(stranger), /no living character/)
    await assert.rejects(transact(session => journals.keep(stranger, mark('forged'), session)), /no living character/)
    await assert.rejects(transact(session => journals.visit(stranger, 0, visit('forged'), session)), /no living character/)
  }
  assert.deepEqual((await read(b)).marks.entries, [])
  await db.collection('characters').updateOne({ _id: a._id }, { $set: { status: 'dead' } })
  await assert.rejects(read(a), /no living character/)
  await assert.rejects(transact(session => journals.keep(a, mark('late'), session)), /no living character/)
  assert.deepEqual(await records.findOne({ _id: a._id }), before)
  await db.collection('characters').updateOne({ _id: a._id }, { $set: { status: 'alive' } })
  await records.updateOne({ _id: a._id }, { $set: { publication: { ...supersededStarterPublications[0] } } })
  await assert.rejects(read(a), /Invalid field journal/)
})
