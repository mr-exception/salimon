const { spawnSync } = require('node:child_process')
const { randomBytes, randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')
const test = require('node:test')
const { MongoClient } = require('mongodb')
const { openAccountRepository } = require('../dist/accounts/repository')
const { createOutbox } = require('../dist/mail/outbox')
const { runMailWorker } = require('../dist/mail/worker')
const { localAuthMongoUri } = require('./local-auth-mongo.cjs')

test('importing the mail modules starts nothing', () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['-e', `
    const signals = () => ['SIGTERM', 'SIGINT', 'uncaughtException', 'unhandledRejection'].map(name => process.listenerCount(name)).join()
    const before = signals()
    for (const name of ['worker', 'sqs', 'sns', 'provider', 'outbox', 'config']) require('./dist/mail/' + name)
    if (signals() !== before) throw Error('installed a handler')
  `], { env: {}, encoding: 'utf8', timeout: 20_000 })
  // It also ends on its own, so nothing is left running.
  assert.deepEqual([status, stdout, stderr], [0, '', ''])
})

test('the mail worker runs on what it is given and stops when told', { timeout: 60_000 }, async t => {
  const mongodbUri = localAuthMongoUri(), mongodbDatabase = 'core_mail_worker_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase })
  t.after(async () => {
    try {
      await repository.close()
      await client.db(mongodbDatabase).dropDatabase()
    } finally { await client.close() }
  })
  await repository.applyIndexes()
  const ingressKey = randomBytes(32)
  const outbox = createOutbox(repository.models, ingressKey, randomBytes(32))
  const enqueue = () => outbox.enqueue({ accountId: 'fixture', kind: 'account-deleted', to: 'worker@example.test', expiresAt: new Date(Date.now() + 3_600_000) })
  const status = async id => (await repository.models.outbox.findById(id).lean()).status
  const start = (send, overrides = {}) => {
    const stop = new AbortController(), phases = [], sent = []
    let closed = 0
    const provider = { send: async message => { sent.push(message.id); return send?.(stop) ?? 'accepted' }, close: () => { closed++ } }
    const done = runMailWorker({ repository, outbox, provider, apiOrigin: 'https://api.example.test', abuseKey: randomBytes(32), ingressKey,
      signal: stop.signal, onPhase: phase => phases.push(phase), ...overrides })
    return { stop, phases, sent, done, closed: () => closed }
  }

  await t.test('it looks after the accounts first, sends what is queued and closes nothing', async () => {
    const due = await repository.transaction(session =>
      repository.insertAccount({ username: 'due_player', email: 'due@example.test', termsVersion: 'terms', privacyVersion: 'privacy' }, session))
    await repository.models.accounts.updateOne({ _id: due._id }, { $set: { status: 'deleted', deletionDeadline: new Date(Date.now() - 1000) } })
    const ids = [await enqueue(), await enqueue()]
    const worker = start(stop => { if (worker.sent.length === 2) stop.abort() })
    await worker.done
    assert.deepEqual(worker.sent.toSorted(), ids.toSorted())
    // The mail that was on its way when the stop came is recorded as sent.
    assert.deepEqual(await Promise.all(ids.map(status)), ['sent', 'sent'])
    assert.deepEqual(worker.phases, ['reminders', 'purge', 'purge', 'password_resets', 'account_recovery', 'delivery', 'password_resets', 'account_recovery', 'delivery'])
    assert.equal(await repository.models.accounts.exists({ _id: due._id }), null)
    assert.equal(worker.closed(), 0)
    await repository.verifyRuntimeSchema()
  })

  await t.test('a stop wakes an idle worker, and a stopped one does nothing', async () => {
    const worker = start()
    while (!worker.phases.includes('delivery')) await delay(10)
    await delay(100)
    const from = performance.now()
    worker.stop.abort()
    await worker.done
    assert(performance.now() - from < 500)
    const id = await enqueue()
    const stopped = start(undefined, { signal: AbortSignal.abort() })
    await stopped.done
    assert.deepEqual([stopped.phases, stopped.sent, await status(id)], [[], [], 'pending'])
  })

  await t.test('a failure of the database ends it with the phase, and the mail stays queued', async () => {
    const worker = start(undefined, { outbox: { ...outbox, deliverNext: () => Promise.reject(Error('synthetic')) } })
    await assert.rejects(worker.done, /synthetic/)
    assert.equal(worker.phases.at(-1), 'delivery')
    assert.equal(worker.closed(), 0)
    assert.equal(await repository.models.outbox.countDocuments({ status: 'pending' }), 1)
  })
})
