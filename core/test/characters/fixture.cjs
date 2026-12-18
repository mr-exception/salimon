const { randomUUID } = require('node:crypto')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')
const { RunPersistence, applyLifecycleIndexes } = require('../../dist/characters/run-persistence.js')

const regionId = 'outpost'
const frame = (kind, supportId) => ({ version: 1, kind, supportId, regionId, position: [1, 2, 3] })
const command = (operationId, accountId = 'account-a', intent = { kind: 'test' }) => ({
  operationId, accountId, actorId: accountId.replace('account', 'actor'), regionId, tick: { fence: 1, tick: '2' }, intent,
})

async function fixture(t, validateInventory = ({ items }) => { if (!Array.isArray(items)) throw Error('Invalid inventory') }) {
  const uri = localAuthMongoUri()
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
  const name = 'character_test_' + randomUUID().replaceAll('-', '')
  const db = client.db(name)
  t.after(async () => { try { await db.dropDatabase() } finally { await client.close() } })
  await requireLocalReplicaPrimary(client)
  await applyLifecycleIndexes(db)
  await applyLifecycleIndexes(db)
  await db.collection('fixture_owner').insertOne({ _id: regionId, fence: 1, advances: 0 })
  function authority(database) {
    return {
      async authorize(request, session) {
        if (request.actorId !== request.accountId.replace('account', 'actor')) return false
        const write = await database.collection('fixture_owner').updateOne({ _id: request.regionId, fence: request.tick.fence },
          { $inc: { advances: 1 } }, { session })
        return write.modifiedCount === 1
      },
      async validateFrame(position) { return position.supportId !== 'unknown' },
    }
  }
  return { db, uri, name, authority, runs: new RunPersistence(db, authority(db), validateInventory) }
}

module.exports = { fixture, frame, command }
