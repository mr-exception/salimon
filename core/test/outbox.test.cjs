const test = require('node:test')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { MongoClient } = require('mongodb')
const { openAccountRepository } = require('../dist/accounts/repository')
const { createOutbox } = require('../dist/mail/outbox')
const { MockMailProvider } = require('../dist/mail/provider')

test('durable mail outbox on a real replica set', async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_mail_test_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  let repository
  t.after(async () => {
    try {
      await repository?.close()
      await client.db(mongodbDatabase).dropDatabase()
    } finally { await client.close() }
  })
  const config = { mongodbUri, mongodbDatabase }
  repository = await openAccountRepository(config)
  await repository.applyIndexes()
  let now = new Date()
  const clock = { now: () => now }
  const key = randomBytes(32)
  const suppressionKey = randomBytes(32)
  let outbox = createOutbox(repository.models, key, suppressionKey, clock)
  const advance = ms => { now = new Date(+now + ms) }
  const mock = new MockMailProvider()
  const record = id => repository.models.outbox.findById(id).lean()
  async function enqueue(to) {
    const input = {
      accountId: 'test-account', kind: 'verification', expiresAt: new Date(+now + 3600000),
      to, url: 'https://example.test/verify?token=synthetic-token', tokenHash: randomUUID(),
    }
    await repository.models.tokens.create({
      accountId: input.accountId, purpose: input.kind, tokenHash: input.tokenHash,
      addressKey: to, expiresAt: input.expiresAt, createdAt: now,
    })
    return { ...input, id: await outbox.enqueue(input) }
  }


  await t.test('compiled worker drains the queue in mock mode with no provider credentials', async () => {
    const { id } = await enqueue('worker@example.test')
    const child = spawn(process.execPath, ['dist/mail/main.js', 'worker'], {
      env: {
        NODE_ENV: 'test', MONGODB_URI: mongodbUri, MONGODB_DATABASE: mongodbDatabase,
        MAIL_PROVIDER: 'mock', MAIL_PAYLOAD_KEY: key.toString('base64'),
        MAIL_SUPPRESSION_KEY: suppressionKey.toString('base64'),
        AUTH_ABUSE_KEY: randomBytes(32).toString('base64'),
      },
      stdio: 'ignore',
    })
    const exited = once(child, 'exit')
    try {
      const stopAt = Date.now() + 5000
      while ((await record(id)).status === 'pending' && Date.now() < stopAt && child.exitCode === null) {
        await delay(50)
      }
      assert.equal((await record(id)).status, 'sent')
    } finally {
      child.kill()
      await exited
    }
  })

  await t.test('downtime retries survive reopening the repository, with no plaintext or raw provider error persisted', async () => {
    const { id, to, tokenHash } = await enqueue('restart@example.test')
    const failed = new MockMailProvider(async () => { throw new Error('synthetic private provider details') })
    assert.equal(await outbox.deliverNext(failed), true)
    assert.equal(await outbox.deliverNext(mock), false)
    const stored = JSON.stringify(await record(id))
    for (const secret of [to, tokenHash, 'synthetic-token', 'private provider details']) assert.ok(!stored.includes(secret))
    await repository.close()
    repository = await openAccountRepository(config)
    outbox = createOutbox(repository.models, key, suppressionKey, clock)
    advance(30_000)
    await outbox.deliverNext(mock)
    assert.equal((await record(id)).status, 'sent')
    assert.equal((await record(id)).payload, undefined)
  })

  await t.test('competing workers claim once and abandoned leases recover; ambiguous acknowledgements may duplicate', async () => {
    const { id } = await enqueue('ambiguous@example.test')
    await repository.models.outbox.updateOne({ _id: id }, {
      $set: { leaseId: 'abandoned', leaseUntil: new Date(+now + 60000), attempts: 1 },
    })
    assert.equal(await outbox.deliverNext(mock), false)
    advance(60_000)
    const sends = []
    const provider = new MockMailProvider(async message => {
      sends.push(message.id)
      if (sends.length === 1) throw new Error('accepted before connection dropped')
      return 'provider-fixture'
    })
    const competitor = createOutbox(repository.models, key, suppressionKey, clock)
    assert.deepEqual((await Promise.all([outbox.deliverNext(provider), competitor.deliverNext(provider)])).sort(), [false, true])
    assert.equal((await record(id)).attempts, 2)
    advance(60_000)
    await outbox.deliverNext(provider)
    assert.deepEqual(sends, [id, id])
    assert.equal((await record(id)).providerMessageId, 'provider-fixture')
  })

  await t.test('permanent bounce suppresses queued and future mail; consumed tokens are stale', async () => {
    const { id, to } = await enqueue('bounce@example.test')
    await outbox.deliverNext(new MockMailProvider(async () => { throw new Error('timeout') }))
    await outbox.suppress(to, 'bounce')
    await outbox.suppress(to, 'bounce')
    assert.equal((await record(id)).outcome, 'suppressed')
    assert.equal((await record(id)).payload, undefined)
    const future = await enqueue(to)
    const stale = await enqueue('stale@example.test')
    await repository.models.tokens.updateOne({ tokenHash: stale.tokenHash }, { $set: { consumedAt: now } })
    const unexpected = new MockMailProvider(async () => assert.fail('invalid mail reached provider'))
    await outbox.deliverNext(unexpected)
    await outbox.deliverNext(unexpected)
    assert.equal((await record(future.id)).outcome, 'suppressed')
    assert.equal((await record(stale.id)).outcome, 'stale')
  })

  await t.test('retry budget is bounded and expiry removes payload before TTL cleanup', async () => {
    const job = await enqueue('exhausted@example.test')
    const provider = new MockMailProvider(async () => { throw new Error('offline') })
    for (const delay of [30_000, 60_000, 120_000, 240_000, 480_000]) {
      assert.equal(await outbox.deliverNext(provider), true)
      advance(delay)
    }
    assert.equal((await record(job.id)).outcome, 'exhausted')
    assert.equal((await record(job.id)).payload, undefined)
    const expired = await enqueue('expired@example.test')
    advance(3600000)
    assert.equal(await outbox.deliverNext(mock), false)
    assert.equal((await record(expired.id)).payload, undefined)
  })
})
