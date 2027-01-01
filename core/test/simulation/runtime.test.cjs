const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { MongoClient } = require('mongodb')
const { test } = require('node:test')
const { createRuntimeApp } = require('../../dist/app')
const { loadConfig } = require('../../dist/config')
const { openSimulation } = require('../../dist/simulation/runtime')
const { simulationOwnerFence } = require('../../dist/simulation/owner-fence')
const { openWorldCatalog } = require('../../dist/world/catalog')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')

// The first owner creates its collections, which can take a slow database more than half a second.
const limits = { pulseMs: 5, leaseMs: 30_000, heartbeatMs: 250, ioTimeoutMs: 5000, clockGapMs: 500,
  regions: 2, catchUpSteps: 3, tickDebt: 25, queuedCommands: 3, pendingEffects: 2, snapshotEveryTicks: 1 }

async function fixture(t) {
  const uri = localAuthMongoUri()
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
  const db = client.db('simulation_test_' + randomUUID().replaceAll('-', ''))
  const cleanups = []
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup()
    } finally {
      try { await db.dropDatabase() } finally { await client.close() }
    }
  })
  await requireLocalReplicaPrimary(client)
  return { db, uri, cleanups }
}

async function until(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return
    await delay(20)
  }
  assert.fail('Fenced simulation operation did not settle')
}

test('compiled Core joins the production owner, pinned world epoch and readiness', async t => {
  const { db, uri, cleanups } = await fixture(t)
  const catalog = await openWorldCatalog()
  const publication = catalog.publication()
  const epoch = catalog.requireSource(publication).referenceEpoch
  const data = db.collection('fixture_simulation')
  let now = 0n
  const clock = () => now
  const region = (recoveredTick = '0') => ({
    id: 'site:vesper:arrival', recoveredTick, state: [],
    domain: {
      step(state, _context, commands) {
        return { state: [...state, ...commands.map(command => command.command)], effects: [] }
      },
      reconcile(state) { return state },
    },
    async commit() { throw Error('No critical effects in this fixture') },
    async publish(context, state, session) { await data.insertOne({ ...context, state }, { session }) },
  })
  const anchor = (liveTick = '0') => ({ epoch, liveTick, monotonicNs: now })
  const open = (tick = '0', settings = limits, world = publication) =>
    openSimulation(db, world, anchor(tick), settings, [region(tick)], clock)
  await assert.rejects(open('0', { ...limits, tickDebt: undefined }), /limits/)
  await assert.rejects(open('0', limits, { ...publication, revision: 'mismatch' }), /mismatch/)
  const ownership = await Promise.allSettled([open(), open()])
  assert.equal(ownership.filter(result => result.status === 'fulfilled').length, 1)
  const owner = ownership.find(result => result.status === 'fulfilled').value
  cleanups.push(() => owner.close())
  const app = await createRuntimeApp(loadConfig({ NODE_ENV: 'test', MONGODB_URI: uri, MONGODB_DATABASE: db.databaseName }), {}, owner)
  cleanups.push(() => app.close())
  await app.listen(0, '127.0.0.1')
  const url = await app.getUrl()
  const ready = () => fetch(url + '/api/v1/health/ready')
  assert.equal((await ready()).status, 200)
  owner.admit('site:vesper:arrival', 'first', ['ship'])
  owner.admit('site:vesper:arrival', 'second', ['ship'])
  now += 16_666_666n
  owner.advance()
  assert.equal(owner.metrics()['site:vesper:arrival'].tick, '0')
  now += 1n
  owner.advance()
  await until(() => data.countDocuments({ tick: '1' }))
  const first = await data.findOne({ tick: '1' })
  assert.deepEqual(first.state, ['first', 'second'])
  assert.deepEqual(first.epoch, { ...epoch, nanos: epoch.nanos + 16_666_666 })
  assert.equal(first.fence, 1)
  now += 501_000_000n
  owner.advance()
  assert.equal(owner.metrics()['site:vesper:arrival'].reason, 'clock')
  assert.equal((await ready()).status, 503)
  assert.throws(() => owner.admit('site:vesper:arrival', 'late', ['ship']), /unavailable/)
  await owner.close()
  await assert.rejects(open(), /predates published/)
  const successor = await open('1')
  cleanups.push(() => successor.close())
  now += 16_666_667n
  successor.advance()
  await until(() => data.countDocuments({ tick: '2' }))
  assert.ok((await data.findOne({ tick: '2' })).fence > first.fence)
})

test('stale Mongo owner cannot advance a durable effect or publication after handoff', async t => {
  const { db } = await fixture(t)
  const old = simulationOwnerFence(db, 'fixture timeline', 2000, 500)
  const next = simulationOwnerFence(db, 'fixture timeline', 2000, 500)
  const unrelated = simulationOwnerFence(db, 'other timeline', 2000, 500)
  const oldFence = await old.acquire()
  await assert.rejects(next.acquire(), /unavailable/)
  await db.collection('simulation_metadata').updateOne({ _id: 'universe' }, { $set: { expiresAt: new Date(0) } })
  await assert.rejects(unrelated.acquire(), /unavailable/)
  const nextFence = await next.acquire()
  assert.equal(nextFence, oldFence + 1)
  assert.equal(await old.renew(oldFence), false)
  await assert.rejects(old.transact(oldFence, async () => assert.fail('stale effect executed')), /Stale simulation owner/)
  await old.release(oldFence)
  assert.equal(await next.renew(nextFence), true)
  await next.transact(nextFence, session => db.collection('fixture_authority').insertOne({ fence: nextFence }, { session }))
  assert.equal(await db.collection('fixture_authority').countDocuments(), 1)
  await next.release(nextFence)
})

test('the transactions of one owner take turns, also after one failed', async t => {
  const { db } = await fixture(t)
  const owner = simulationOwnerFence(db, 'fixture timeline', 20_000, 5000)
  const fence = await owner.acquire(), rows = db.collection('fixture_turns')
  let running = 0, attempts = 0
  const results = await Promise.allSettled([0, 1, 2, 3, 4, 5].map(turn => owner.transact(fence, async session => {
    attempts++
    assert.equal(++running, 1)
    try {
      await rows.insertOne({ turn }, { session })
      if (turn === 2) throw Error('refused')
    } finally { running-- }
  })))
  assert.deepEqual(results.map(({ status }) => status === 'fulfilled'), [true, true, false, true, true, true])
  assert.equal(attempts, 6)
  assert.deepEqual((await rows.find().sort({ _id: 1 }).toArray()).map(({ turn }) => turn), [0, 1, 3, 4, 5])
  await owner.release(fence)
})

test('a transaction left open by a lost connection holds the owner no longer than its timeout', { timeout: 30_000 }, async t => {
  const { db, cleanups } = await fixture(t)
  const owner = simulationOwnerFence(db, 'fixture timeline', 20_000, 500)
  const fence = await owner.acquire()
  const abandoned = db.client.startSession()
  cleanups.push(() => abandoned.endSession())
  abandoned.startTransaction()
  assert.equal(await owner.lock(fence, abandoned), true)
  for (const blocked of [() => owner.renew(fence), () => owner.release(fence),
    () => owner.transact(fence, async () => assert.fail('conflicting effect executed'))]) {
    const began = performance.now()
    await assert.rejects(blocked(), /time/)
    assert.ok(performance.now() - began < 5000)
  }
  await abandoned.abortTransaction()
  assert.equal(await owner.renew(fence), true)
})
