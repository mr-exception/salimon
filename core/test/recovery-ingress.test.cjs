const assert = require('node:assert/strict')
const { randomBytes, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('./local-auth-mongo.cjs')
const { openAccountRepository } = require('../dist/accounts/repository')
const { recoveryIngress } = require('../dist/accounts/recovery-ingress')

test('recovery ingress caps concurrent admissions, preserves failed work and reclaims expired slots', async t => {
  const uri = localAuthMongoUri()
  const database = 'recovery_test_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
  let repository
  t.after(async () => {
    await repository?.close()
    try { await client.db(database).dropDatabase() } finally { await client.close() }
  })
  await requireLocalReplicaPrimary(client)
  repository = await openAccountRepository({ mongodbUri: uri, mongodbDatabase: database })
  await repository.applyIndexes()
  await repository.verifyRuntimeSchema()
  const key = randomBytes(32)
  let now = Date.now()
  const clock = { now: () => new Date(now) }
  const first = recoveryIngress(repository, key, 'reset', clock)
  const second = recoveryIngress(repository, key, 'reset', clock)
  for (let batch = 0; batch < 10; batch++) {
    await Promise.all([0, 1, 2, 3].map(offset =>
      (offset % 2 ? first : second).submit(`fixture-${batch * 4 + offset}@example.test`)))
  }
  assert.equal(await repository.models.recoveryRequests.countDocuments(), 32)
  assert.equal(await first.submit('overflow@example.test'), false)
  await assert.rejects(first.processNext(async () => { throw Error('fixture rollback') }), /fixture rollback/)
  assert.equal(await repository.models.recoveryRequests.countDocuments(), 32)
  const processed = new Set()
  await Promise.all([first, second].map(async queue => {
    // Record a value only on each committed callback return.
    for (;;) {
      let committed
      if (!await queue.processNext(async value => { committed = value })) break
      assert.equal(processed.has(committed), false)
      processed.add(committed)
    }
  }))
  assert.equal(processed.size, 32)
  assert.equal(await first.submit('old@example.test'), true)
  now += 30 * 60_000
  assert.equal(await second.processNext(async () => assert.fail('Expired request executed')), false)
  assert.equal(await second.submit('new@example.test'), true)
  assert.equal(await first.processNext(async value => assert.equal(value, 'new@example.test')), true)
})
