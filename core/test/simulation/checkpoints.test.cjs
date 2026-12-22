const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { test } = require('node:test')
const { BSON, MongoClient } = require('mongodb')
const { physicalCheckpointStore } = require('../../dist/simulation/checkpoints')
const { criticalOperations, migrateCriticalOperations } = require('../../dist/simulation/critical-operations')
const { simulationOwnerFence } = require('../../dist/simulation/owner-fence')
const { qualifyRestartClock } = require('../../dist/simulation/restart-clock')
const { openClockedCheckpointedSimulation } = require('../../dist/simulation/runtime')
const { openWorldCatalog } = require('../../dist/world/catalog')
const { worldEpochAfterTicks } = require('../../dist/world/epoch')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')
const { id, start, pack, unpack, limits, physicalFixture } = require('./checkpoint-worker.cjs')

async function fixture(t) {
  const uri = localAuthMongoUri()
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
  const db = client.db('physical_checkpoint_' + randomUUID().replaceAll('-', ''))
  const cleanups = []
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup()
    } finally {
      try { await db.dropDatabase() } finally { await client.close() }
    }
  })
  await requireLocalReplicaPrimary(client)
  return { uri, db, cleanups }
}

async function until(check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await check()) return
    await delay(20)
  }
  assert.fail('Checkpoint operation did not settle')
}

const headOf = db => db.collection('simulation_checkpoint_heads').findOne({ _id: id })
const manifestOf = async db => {
  const head = await headOf(db)
  return db.collection('simulation_checkpoint_manifests').findOne({ _id: head.entries[0].digest })
}

test('qualified UTC anchors remain on the same TT timeline and reject stale, stepped or unsynchronized samples', () => {
  const epoch = { day: 20454, nanos: 69_184_000_000, scale: 'tt' }
  const originUnixNs = 1_767_225_600_000_000_000n
  const policy = { maxSampleAgeNs: 10_000_000n, maxUncertaintyNs: 1_000_000n, maxClockDisagreementNs: 2_000_000n }
  let monotonicNs = 20_000_000n
  let sample = { unixNs: originUnixNs + monotonicNs, monotonicNs, taiMinusUtcSeconds: 37,
    uncertaintyNs: 1_000_000n, synchronized: true }
  const qualify = () => qualifyRestartClock(epoch, () => sample, policy, () => monotonicNs)
  const first = qualify()
  assert.deepEqual(first.anchor, { epoch, monotonicNs, liveTick: '1', fractionalTick: 140_000_000n })
  monotonicNs += 50_000_000n
  assert.throws(first.assertHealthy, /Unverified restart clock/)
  sample = { ...sample, monotonicNs, unixNs: originUnixNs + monotonicNs }
  first.assertHealthy()
  const successor = qualify()
  assert.equal(successor.anchor.liveTick, '4')
  assert.equal(successor.anchor.fractionalTick, first.anchor.fractionalTick)
  sample.unixNs += 5_000_000n
  assert.throws(first.assertHealthy, /disagrees with monotonic time/)
  sample.synchronized = false
  assert.throws(qualify, /Unverified restart clock/)
})

test('clocked Core blocks out-of-budget restart and drops admission on a UTC jump', async t => {
  const { db, cleanups } = await fixture(t)
  const catalog = await openWorldCatalog()
  const publication = catalog.publication()
  const epoch = catalog.requireSource(publication).referenceEpoch
  const originUnixNs = 1_767_225_600_000_000_000n
  const policy = { maxSampleAgeNs: 0n, maxUncertaintyNs: 0n, maxClockDisagreementNs: 0n }
  let time = 0n, jump = 0n
  const clock = { policy, readUtc: () => ({ unixNs: originUnixNs + time + jump, monotonicNs: time,
    taiMinusUtcSeconds: 37, uncertaintyNs: 0n, synchronized: true }) }
  const open = () => openClockedCheckpointedSimulation(db, publication, epoch,
    { ...limits, catchUpSteps: 1, tickDebt: 1 }, [physicalFixture(db)], clock, () => time)
  const first = await open()
  await first.close()
  const head = await headOf(db)
  time = 35_000_000n
  await assert.rejects(open(), error => {
    assert.match(error.cause.message, /configured recovery bound/)
    return true
  })
  assert.deepEqual(await headOf(db), head)

  time = 20_000_000n
  const successor = await open()
  cleanups.push(() => successor.close())
  assert.equal((await manifestOf(db)).tick, '1')
  assert.equal(successor.ready(), true)
  time = 33_333_334n
  successor.advance()
  assert.equal(successor.metrics()[id].tick, '2')
  jump = 50_000_000n
  assert.equal(successor.ready(), false)
  jump = 0n
  successor.advance()
  assert.equal(successor.metrics()[id].reason, 'clock')
  assert.throws(() => successor.admit(id, { kind: 'move' }, ['pilot']), /unavailable/)
})

test('verified cadence, global freshness gate and failed checkpoint writes through compiled runtime', async t => {
  const { db, cleanups } = await fixture(t)
  let time = 0n
  const peer = id + ':peer'
  const runtime = await start(db, () => time, '0', undefined, region => [region, { ...region, id: peer }])
  cleanups.push(() => runtime.close())
  assert.equal(runtime.ready(), true)
  assert.equal((await manifestOf(db)).tick, '0')
  time = 4_999_000_000n
  runtime.advance()
  assert.equal((await manifestOf(db)).tick, '0')
  time = 5_000_000_000n
  runtime.advance()
  // Advance the manual clock only after both owners have observed the publication acknowledgment.
  await until(() => runtime.metrics()[id].checkpointAgeMs === 0 && runtime.metrics()[peer].checkpointAgeMs === 0)
  assert.equal((await manifestOf(db)).tick, '300')
  const good = (await headOf(db)).entries[0]

  // Reject one region's new candidate manifests on the real replica set without affecting
  // owners, prior snapshots, or the canonical critical-operation collections.
  await db.command({ collMod: 'simulation_checkpoint_manifests',
    validator: { regionId: peer } })
  time = 10_000_000_000n
  runtime.advance()
  await until(() => runtime.metrics()[id].checkpointFailedAttempts === 1)
  assert.deepEqual((await headOf(db)).entries[0], good)
  assert.equal(runtime.metrics()[id].checkpointAgeMs, 5000)
  await until(() => runtime.metrics()[peer].checkpointAgeMs === 0)
  time = 34_999_000_000n
  runtime.advance()
  assert.equal(runtime.ready(), true)
  time = 35_000_000_000n
  runtime.advance()
  assert.equal(runtime.ready(), false)
  assert.equal(runtime.metrics()[id].reason, 'checkpoint')
  assert.equal(runtime.metrics()[peer].reason, 'checkpoint')
  assert.throws(() => runtime.admit(id, { kind: 'move' }, ['pilot']), /unavailable/)
  assert.equal(runtime.metrics()[id].blockedAdmissions, 1)
  await runtime.close()
})

test('restart preserves the verified head when the elapsed interval cannot be advanced', async t => {
  const { db, cleanups } = await fixture(t)
  const clock = () => 0n
  const first = await start(db, clock)
  await first.close()
  const head = await headOf(db)
  const publications = db.collection('simulation_publication_heads')
  const publication = await publications.findOne({ _id: id })
  const withoutAdvancement = region => [{ ...region, checkpoint: { ...region.checkpoint, advance: undefined } }]

  await assert.rejects(start(db, clock, '1', undefined, withoutAdvancement), error => {
    assert.match(error.message, /No verified physical checkpoint is recoverable/)
    assert.match(error.cause.message, /Validated offline advancement is required/)
    return true
  })
  assert.deepEqual(await headOf(db), head)
  assert.deepEqual(await publications.findOne({ _id: id }), publication)

  const sameTick = await start(db, clock, '0', undefined, withoutAdvancement)
  cleanups.push(() => sameTick.close())
  assert.equal(sameTick.ready(), true)
})

test('child termination preserves committed changes, discards uncommitted writes and recovers exactly once', async t => {
  const { db, uri, cleanups } = await fixture(t)
  const custody = db.collection('fixture_durable_custody')
  const metadata = db.collection('simulation_metadata')
  async function child(activation) {
    const proc = fork(join(__dirname, 'checkpoint-worker.cjs'), [uri, db.databaseName, activation])
    cleanups.push(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL') })
    const [message] = await once(proc, 'message')
    assert.equal(message, 'ready')
    return proc
  }
  async function terminate(proc) {
    const exit = once(proc, 'exit')
    proc.kill('SIGKILL')
    assert.deepEqual(await exit, [null, 'SIGKILL'])
    // Expire the dead owner's test lease without a ninety-second wait.
    await metadata.updateOne({ _id: 'universe' }, { $set: { expiresAt: new Date(0) } })
  }

  const first = await child('0')
  first.send({ id: 'take-once', kind: 'transfer' })
  await until(async () => (await custody.findOne({ _id: 'pilot' }))?.commits === 1)
  assert.equal((await manifestOf(db)).watermark, '0')
  await terminate(first)

  const second = await child('1')
  assert.equal((await manifestOf(db)).watermark, '1')
  const retry = once(second, 'message')
  second.send({ id: 'take-once', kind: 'transfer' })
  assert.equal((await retry)[0], 'settled')
  second.send({ id: 'terminal', kind: 'destroy' })
  await until(async () => (await custody.findOne({ _id: 'pilot' }))?.alive === false)
  assert.equal((await custody.findOne({ _id: 'pilot' })).inventory, 2)
  await terminate(second)

  let time = 0n
  const owner = await start(db, () => time, '4', undefined, region => [{ ...region, checkpoint: {
    ...region.checkpoint,
    async advance(state, from, through, _session, evidence) {
      assert.equal(evidence.watermark, '1')
      assert.match(evidence.digest, /^[a-f0-9]{64}$/)
      assert.equal(state.alive, through.tick === '3', 'terminal overlay belongs after the tick 3 interval')
      assert.equal(from.tick, through.tick === '3' ? '1' : '3')
      return state
    },
  } }])
  assert.equal(owner.metrics()[id].durableWatermark, '2')
  await owner.close()
  const manifest = await manifestOf(db)
  const ship = manifest.chunks.find(chunk => chunk.kind === 'ships')
  assert.deepEqual(unpack((await db.collection('simulation_checkpoint_chunks').findOne({ _id: ship.digest })).payload),
    { alive: false })
  assert.equal((await custody.findOne({ _id: 'pilot' })).commits, 2)

  const anotherDb = db.client.db(db.databaseName + '_rollback')
  const rollbackProcess = fork(join(__dirname, 'checkpoint-worker.cjs'), [uri, anotherDb.databaseName, '0'])
  cleanups.push(async () => {
    if (rollbackProcess.exitCode === null && rollbackProcess.signalCode === null) rollbackProcess.kill('SIGKILL')
    await anotherDb.dropDatabase()
  })
  assert.equal((await once(rollbackProcess, 'message'))[0], 'ready')
  const writing = once(rollbackProcess, 'message')
  rollbackProcess.send({ id: 'uncommitted', kind: 'transfer' })
  const [uncommitted] = await writing
  assert.equal(uncommitted.write, 'uncommitted')
  const exit = once(rollbackProcess, 'exit')
  rollbackProcess.kill('SIGKILL')
  await exit
  // End the killed process's exact session so the test need not wait for MongoDB's transaction reaper.
  await anotherDb.admin().command({ killSessions: [BSON.EJSON.parse(uncommitted.session)] })
  await anotherDb.collection('simulation_metadata').updateOne({ _id: 'universe' }, { $set: { expiresAt: new Date(0) } })
  const recovered = await start(anotherDb, () => time, '1')
  assert.equal(recovered.metrics()[id].durableWatermark, '0')
  assert.equal(await anotherDb.collection('fixture_durable_custody').countDocuments(), 0)
  await recovered.close()
})

test('candidate verification, history fallback, retention and stale-fence rejection', async t => {
  const { db, cleanups } = await fixture(t)
  const catalog = await openWorldCatalog()
  const publication = catalog.publication()
  const origin = catalog.requireSource(publication).referenceEpoch
  const lease = simulationOwnerFence(db, 'fixture:checkpoints', 10_000, 2_000)
  const fence = await lease.acquire()
  const store = physicalCheckpointStore(db, publication, origin, lease.transact, 2_000)
  const state = offset => ['ships', 'characters', 'planetary-regions', 'scheduler'].map(kind =>
    ({ kind, name: 'fixture', payload: pack(kind === 'ships' ? { offset } : {}) }))
  const context = (tick, ownerFence = fence) =>
    ({ regionId: id, fence: ownerFence, tick: String(tick), epoch: worldEpochAfterTicks(origin, String(tick)) })
  for (let tick = 0; tick < 13; tick++) await store.publish(await store.stage(context(tick), '0', state(tick)))
  const head = await headOf(db)
  assert.equal(head.entries.length, 12)
  assert.equal(await db.collection('simulation_checkpoint_manifests').countDocuments(), 12)

  const corrupt = await store.stage(context(13), '0', state(13))
  const chunk = corrupt.manifest.chunks.find(value => value.kind === 'ships')
  await db.collection('simulation_checkpoint_chunks').updateOne({ _id: chunk.digest }, { $set: { payload: pack('damaged') } })
  await assert.rejects(store.publish(corrupt), /verification/)
  assert.deepEqual(await headOf(db), head)
  const pending = await store.stage(context(14), '0', state(14))
  await lease.release(fence)

  const successor = simulationOwnerFence(db, 'fixture:checkpoints', 10_000, 2_000)
  const next = await successor.acquire()
  cleanups.push(() => successor.release(next))
  await assert.rejects(store.publish(pending), /Stale simulation owner/)
  const newest = await manifestOf(db)
  await db.collection('simulation_checkpoint_chunks').deleteOne({ _id: newest.chunks.find(value => value.kind === 'ships').digest })
  const recover = physicalCheckpointStore(db, publication, origin, successor.transact, 2_000)
  const retained = recover.retained(id, next)
  assert.equal((await retained.next()).value.manifest.tick, '11')
  await retained.return()
  await db.collection('simulation_checkpoint_heads').deleteOne({ _id: id })
  assert.equal((await recover.retained(id, next).next()).done, true)
})

test('lost commit acknowledgment, receipt retry and expiry never execute canonical writes twice', async t => {
  const { db, cleanups } = await fixture(t)
  await migrateCriticalOperations(db)
  const journal = criticalOperations(db)
  const owner = simulationOwnerFence(db, 'fixture:receipts', 10_000, 2_000)
  const fence = await owner.acquire()
  cleanups.push(() => owner.release(fence))
  const transact = action => owner.transact(fence, action)
  await transact(session => journal.initialize(id, session))

  const identity = operationId => ({ scope: 'pilot', operationId, intentDigest: 'a'.repeat(64) })
  let attempts = 0
  const execute = async session => {
    attempts++
    await db.collection('fixture_credits').insertOne({ item: 'ore' }, { session })
    return { kind: 'committed', receipt: 'credited', recovery: '{"count":1}' }
  }
  const settle = () => transact(session => journal.settle(id, '7', identity('first'), session, () => execute(session)))
  await assert.rejects((async () => {
    await settle()
    throw Error('Commit acknowledgment was lost before reaching caller')
  })(), /acknowledgment/)
  assert.deepEqual(await settle(), { kind: 'committed', sequence: '1', receipt: 'credited' })
  const marker = db.collection('simulation_critical_operations')
  const receipt = db.collection('simulation_critical_receipts')
  const query = { _id: JSON.stringify([id, 'pilot', 'first']) }
  const rejected = () => transact(session => journal.settle(id, '7', identity('rejected'), session,
    async () => ({ kind: 'rejected', receipt: 'rejected' })))
  assert.deepEqual(await rejected(), { kind: 'rejected', receipt: 'rejected' })
  const rejectedMarker = await marker.findOne({ _id: JSON.stringify([id, 'pilot', 'rejected']) })
  assert.equal(rejectedMarker.sequence, undefined)
  assert.ok(rejectedMarker.expiresAt.getTime() < Date.now() + 2 * 86_400_000)
  assert.deepEqual(await transact(session => journal.settle(id, '7',
    { ...identity('first'), intentDigest: 'b'.repeat(64) }, session, () => execute(session))), { kind: 'conflict' })
  const settled = await marker.findOne(query)
  assert.equal(settled.expiresAt.getTime(), (await receipt.findOne(query)).expiresAt.getTime())
  assert.ok(settled.expiresAt.getTime() >= Date.now() + 6 * 86_400_000)
  await marker.updateOne(query, { $set: { expiresAt: new Date(0) } })
  await receipt.deleteOne(query)
  assert.deepEqual(await settle(), { kind: 'expired' })
  assert.equal(attempts, 1)
  assert.equal(await db.collection('fixture_credits').countDocuments(), 1)
  const replay = () => transact(session => journal.reconcile(id, '0', '0', '7', [], session,
    async (results, payload, tick) => [...results, [JSON.parse(payload), tick]]))
  assert.deepEqual(await replay(), { watermark: '1', state: [[{ count: 1 }, '7']] })
  await db.collection('simulation_critical_events').deleteMany({})
  await assert.rejects(replay(), /Incomplete critical-operation history/)
})
