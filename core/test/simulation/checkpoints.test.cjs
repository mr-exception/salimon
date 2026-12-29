const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { test } = require('node:test')
const { BSON, MongoClient } = require('mongodb')
const { physicalCheckpointStore } = require('../../dist/simulation/checkpoints')
const { criticalOperations, migrateCriticalOperations } = require('../../dist/simulation/critical-operations')
const { simulationOwnerFence } = require('../../dist/simulation/owner-fence')
const { errorCategory } = require('../../dist/diagnostics')
const { qualifyRestartClock } = require('../../dist/simulation/restart-clock')
const { openChronyClock } = require('../../dist/simulation/chrony-clock')
const { openChronyCheckpointedSimulation, openClockedCheckpointedSimulation } = require('../../dist/simulation/runtime')
const { RunPersistence, RunTransaction, applyLifecycleIndexes } = require('../../dist/characters/run-persistence')
const { settlePodPowerTick, startPodPower } = require('../../dist/characters/pod-power')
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

async function chronyFixture(t) {
  const root = join(__dirname, '../../../client/test-results')
  await mkdir(root, { recursive: true })
  const directory = await mkdtemp(join(root, 'chrony-clock-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const chronycPath = join(directory, 'tracking.cjs')
  const leapSecondsPath = join(directory, 'leap-seconds.list')
  const monitorPort = 12323
  const setReport = (status, options = {}) => writeFile(join(directory, 'report.json'), JSON.stringify({ status, ...options }))
  const setExpiry = milliseconds => writeFile(leapSecondsPath,
    '#@ ' + String(Math.floor(milliseconds / 1000) + 2_208_988_800) + '\n3692217600 37\n')
  await writeFile(chronycPath, `#!${process.execPath}
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const args = ${JSON.stringify(['-n', '-c', '-h', '127.0.0.1', '-p', String(monitorPort), 'tracking'])}
if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(args)) process.exit(1)
const { status, referenceId = 'C0000201', delayMs = 0, dispersion = '0.00025' } = JSON.parse(readFileSync(join(__dirname, 'report.json')))
console.log([referenceId, '192.0.2.1', 2, ((Date.now() - delayMs) / 1000).toFixed(3),
  '0.001', 0, 0, 0, 0, 0, '0.0005', dispersion, 1, status].join(','))
`, { mode: 0o700 })
  await setExpiry(Date.now() + 86_400_000)
  await setReport('Normal')
  return { setExpiry, setReport, options: { chronycPath, leapSecondsPath, monitorPort,
    pollMs: 25, commandTimeoutMs: 3000, maxReferenceAgeMs: 10_000 } }
}

test('Chrony rejects local, stale and leap-ambiguous time evidence', async t => {
  const { options, setReport, setExpiry } = await chronyFixture(t)
  const healthy = await openChronyClock(options)
  try {
    const sample = healthy.readUtc()
    assert.equal(sample.synchronized, true)
    assert.equal(sample.taiMinusUtcSeconds, 37)
    assert.ok(sample.uncertaintyNs >= 2_500_000n)
    await setReport('Not synchronised')
    await until(() => {
      try { healthy.readUtc(); return false } catch { return true }
    })
  } finally { healthy.close() }

  for (const status of ['Not synchronised', 'Insert second', 'Delete second']) {
    await setReport(status)
    await assert.rejects(openChronyClock(options), /not synchronized to an external reference/)
  }
  await setReport('Normal', { referenceId: '7F7F0101' })
  await assert.rejects(openChronyClock(options), /not synchronized to an external reference/)
  await setReport('Normal', { delayMs: 60_000 })
  await assert.rejects(openChronyClock(options), /reference is stale/)
  await setReport('Normal')
  await setExpiry(Date.now() - 86_400_000)
  await assert.rejects(openChronyClock(options), /missing or expired/)
  const boundary = Math.floor(Date.now() / 1000) + 2_208_988_800
  await writeFile(options.leapSecondsPath, `#@ ${boundary + 86_400}\n3692217600 37\n${boundary} 38\n`)
  await setReport('Normal', { dispersion: '5.000' })
  await assert.rejects(openChronyClock(options), /uncertainty crosses a leap-second boundary/)
})

test('Chrony-backed Core admission stops when the monitoring daemon loses synchronization', async t => {
  const { db, cleanups } = await fixture(t)
  const { options, setReport } = await chronyFixture(t)
  const publication = (await openWorldCatalog()).publication()
  const ttNs = BigInt(Date.now() - 5000) * 1_000_000n + 69_184_000_000n
  const dayNs = 86_400_000_000_000n
  const origin = { day: Number(ttNs / dayNs), nanos: Number(ttNs % dayNs), scale: 'tt' }
  const runtime = await openChronyCheckpointedSimulation(db, publication, origin, limits, [physicalFixture(db)],
    options, { maxSampleAgeNs: 3_000_000_000n, maxUncertaintyNs: 2_000_000_000n, maxClockDisagreementNs: 50_000_000n })
  cleanups.push(() => runtime.close())
  assert.equal(runtime.ready(), true)
  assert.ok(BigInt((await manifestOf(db)).tick) > 0n)
  await setReport('Not synchronised')
  await until(() => !runtime.ready())
  runtime.advance()
  assert.equal(runtime.metrics()[id].reason, 'clock')
  assert.throws(() => runtime.admit(id, { kind: 'move' }, ['pilot']), /unavailable/)
})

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
    assert.equal(errorCategory(error), 'downtime_exceeds_recovery_bound')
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

test('offline pod failure, death, receipt and checkpoint publish atomically across restart', async t => {
  const { db, cleanups } = await fixture(t)
  const catalog = await openWorldCatalog()
  const publication = catalog.publication()
  const source = catalog.requireSource(publication)
  const originUnixNs = 1_767_225_600_000_000_000n
  const policy = { maxSampleAgeNs: 0n, maxUncertaintyNs: 0n, maxClockDisagreementNs: 0n }
  let time = 0n
  const clock = { policy, readUtc: () => ({ unixNs: originUnixNs + time, monotonicNs: time,
    taiMinusUtcSeconds: 37, uncertaintyNs: 0n, synchronized: true }) }
  const identity = { accountId: 'offline-account', actorId: 'offline-actor', regionId: id }
  const authority = { authorize: async () => true, validateFrame: async () => true }
  const inventory = { items: {}, quantities: {}, capacityGrams: 10_000, capacitySlots: 12 }
  const validate = value => assert.deepEqual(value, inventory)
  const frame = { version: 1, kind: 'ship-local', regionId: id, supportId: 'offline-ship', position: [1, 0, 0] }
  const pod = startPodPower('offline-pod', { watts: 2, wearPerTick: 1, maximumDurability: 2, priority: 1 })
  const initial = { tick: '0', terminal: null, pod, power: { version: 1, revision: 0, capacityQ: 2,
    freeQ: 2, safetyQ: 0, safetyTargetQ: 0, reservations: [] } }
  await applyLifecycleIndexes(db)
  await new RunPersistence(db, authority, validate).execute({ ...identity, tick: { fence: 1, tick: '0' },
    operationId: 'setup', intent: { kind: 'fixture' } }, async records => {
    const run = await records.createRun({ id: 'offline-run', ownedShipId: frame.supportId, frame, inventory })
    const module = await records.createPod(pod.podId, frame.supportId, frame, pod)
    return records.bind(run, module)
  })
  const terminal = db.collection('character_terminal_outcomes')
  const events = db.collection('simulation_critical_events')
  const manifests = db.collection('simulation_checkpoint_manifests')
  const seeded = physicalFixture(db)
  function podStep(state, tick) {
    source.sample(tick.epoch)
    const result = settlePodPowerTick(state.power, [{ pod: state.pod, occupant: state.terminal ? null :
      { runId: 'offline-run', presence: 'offline' } }], [], { maxWatts: 0, availableQ: 0 },
    { previous: state.tick, tick: tick.tick })
    const [outcome] = result.outcomes
    return { state: { ...state, tick: tick.tick, pod: outcome.load.pod, power: result.allocation.state },
      effects: outcome.failure ? [{ entities: ['offline-pod'],
        payload: { id: 'pod-failure', kind: outcome.failure.cause, pod: outcome.load.pod } }] : [] }
  }
  let coverage = false
  let duplicateEffect = false
  const region = { ...seeded,
    domain: { step(state, tick) {
      const step = podStep(state, tick)
      return duplicateEffect ? { ...step, effects: [...step.effects, ...step.effects] } : step
    } },
    checkpoint: { ...seeded.checkpoint, initialState: initial,
      capture(state) {
        return ['ships', 'characters', 'planetary-regions', 'scheduler'].map(kind =>
          ({ kind, name: 'offline', payload: pack(kind === 'ships' ? state : {}) }))
      },
      restore(chunks) { return unpack(chunks.find(chunk => chunk.kind === 'ships').payload) },
      clearTransient(state) { return state },
      async advance(state, from, through) {
        for (let next = BigInt(from.tick) + 1n; next <= BigInt(through.tick); next++) {
          const tick = next.toString()
          state = podStep(state, { tick, epoch: worldEpochAfterTicks(source.referenceEpoch, tick) }).state
        }
        return state
      },
      async verifyOfflineTick(_state, tick, _session, evidence) {
        assert.deepEqual(evidence.publication, publication)
        source.sample(tick.epoch)
        return coverage
      },
      async validate(state, tick, session) {
        assert.equal(state.tick, tick.tick)
        assert.equal(state.terminal, (await terminal.findOne({ _id: 'offline-run' }, { session }))?.cause ?? null)
      },
    },
    async commit(tick, effect, session) {
      const records = new RunTransaction(db, session, { ...identity, tick: { fence: tick.fence, tick: tick.tick },
        operationId: effect.id, intent: { kind: effect.kind } }, authority, validate)
      const run = await records.run('offline-run')
      const assigned = await records.bindingForRun(run._id)
      const module = await records.pod(pod.podId)
      const result = await records.terminate(run, assigned, module, effect.kind, inventory)
      await records.changePod(result.pod, 'disabled', effect.pod)
      return { kind: 'committed', receipt: 'terminal', recovery: JSON.stringify({ terminal: effect.kind }) }
    },
  }
  const open = () => openClockedCheckpointedSimulation(db, publication, source.referenceEpoch, limits, [region], clock, () => time)
  const first = await open()
  await first.close()
  const original = await headOf(db)
  await db.command({ collMod: 'simulation_checkpoint_heads', validator: { 'entries.0.digest': original.entries[0].digest } })

  time = 33_333_334n
  await assert.rejects(open(), error => {
    assert.match(error.cause.message, /Offline simulation coverage is unavailable/)
    return true
  })
  coverage = true
  duplicateEffect = true
  await assert.rejects(open(), error => {
    assert.match(error.cause.message, /Overlapping simulation effects/)
    return true
  })
  duplicateEffect = false
  await assert.rejects(open(), { code: 121 })
  assert.deepEqual(await headOf(db), original)
  assert.equal(await manifests.countDocuments(), 2)
  assert.equal(await terminal.countDocuments(), 0)
  assert.equal(await events.countDocuments(), 0)
  assert.equal(await db.collection('simulation_critical_receipts').countDocuments(), 0)
  assert.equal((await db.collection('characters').findOne({ _id: 'offline-run' })).status, 'alive')

  await db.command({ collMod: 'simulation_checkpoint_heads', validator: {} })
  const successor = await open()
  cleanups.push(() => successor.close())
  assert.equal(successor.ready(), true)
  const verified = await manifestOf(db)
  assert.equal(verified.tick, '2')
  assert.equal(verified.watermark, '1')
  assert.equal((await terminal.findOne()).tick.tick, '2')
  assert.equal((await terminal.findOne()).cause, 'power')
  assert.equal((await db.collection('stasis_pods').findOne()).power.durability, 1)
  assert.equal(await db.collection('spawn_bindings').countDocuments({ active: true }), 0)
  assert.equal(await events.countDocuments(), 1)
  const shipChunk = async manifest => unpack((await db.collection('simulation_checkpoint_chunks')
    .findOne({ _id: manifest.chunks.find(chunk => chunk.kind === 'ships').digest })).payload)
  const settled = await shipChunk(verified)
  assert.equal(settled.power.freeQ, 0)
  assert.equal(settled.power.revision, 2)
  await successor.close()

  await manifests.deleteMany({ tick: '2' })
  const again = await open()
  cleanups.push(() => again.close())
  assert.equal(again.ready(), true)
  assert.equal(again.metrics()[id].restoredTick, '0')
  assert.deepEqual(await shipChunk(await manifestOf(db)), settled)
  assert.equal(await terminal.countDocuments(), 1)
  assert.equal(await events.countDocuments(), 1)
  assert.equal(await db.collection('simulation_critical_receipts').countDocuments(), 1)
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
  // MongoDB removes these markers. Those from before operation windows have no such time and stay.
  assert.equal(settled.removeAt.getTime(), settled.expiresAt.getTime())
  assert.equal(rejectedMarker.removeAt.getTime(), rejectedMarker.expiresAt.getTime())
  assert.deepEqual((await marker.indexes()).filter(index => 'expireAfterSeconds' in index).map(({ key }) => key), [{ removeAt: 1 }])
  const replayed = operationId => transact(session => journal.settle(id, '7', { ...identity(operationId), replayOnly: true }, session, () => execute(session)))
  assert.deepEqual(await replayed('first'), { kind: 'committed', sequence: '1', receipt: 'credited' })
  assert.deepEqual(await replayed('never'), { kind: 'expired' })
  assert.equal(await marker.countDocuments(), 2)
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

test('history goes only when every retained checkpoint covers it, a part at a time, and storage stays bounded', async t => {
  const { db, cleanups } = await fixture(t)
  await migrateCriticalOperations(db)
  const catalog = await openWorldCatalog(), publication = catalog.publication()
  const origin = catalog.requireSource(publication).referenceEpoch
  const journal = criticalOperations(db)
  const owner = simulationOwnerFence(db, 'fixture:history', 60_000, 5_000), fence = await owner.acquire()
  cleanups.push(() => owner.release(fence))
  const store = physicalCheckpointStore(db, publication, origin, owner.transact, 5_000)
  const transact = action => owner.transact(fence, action)
  await transact(session => journal.initialize(id, session))
  const events = db.collection('simulation_critical_events'), chunks = db.collection('simulation_checkpoint_chunks')
  const manifests = db.collection('simulation_checkpoint_manifests')
  const context = tick => ({ regionId: id, fence, tick: String(tick), epoch: worldEpochAfterTicks(origin, String(tick)) })
  // Only the ships change, so the other contents are shared by all generations.
  const contents = tick => ['ships', 'characters', 'planetary-regions', 'scheduler'].map(kind =>
    ({ kind, name: 'fixture', payload: pack(kind === 'ships' ? { tick } : {}) }))
  const perGeneration = 5
  let sequence = 0, tick = 0
  async function generation() {
    tick++
    for (let count = 0; count < perGeneration; count++) {
      sequence++
      await transact(session => journal.settle(id, String(tick), { scope: 'pilot', operationId: 'operation-' + sequence, intentDigest: 'a'.repeat(64) },
        session, async () => ({ kind: 'committed', receipt: '', recovery: String(sequence) })))
    }
    await store.publish(await store.stage(context(tick), String(sequence), contents(tick)))
  }
  const covered = () => transact(session => store.coveredWatermark(id, fence, session))
  const compact = (watermark, limit) => transact(session => journal.compact(id, watermark, limit, session))
  const collect = (after, limit) => transact(session => store.collect(id, after, limit, session))
  const recoverable = async () => {
    let candidates = 0
    for await (const { manifest } of store.retained(id, fence)) {
      candidates++
      const { state, watermark } = await transact(session => journal.reconcile(id, manifest.watermark, manifest.tick, String(tick), [], session,
        async (applied, recovery) => [...applied, Number(recovery)]))
      assert.equal(watermark, String(sequence))
      assert.deepEqual(state, Array.from({ length: sequence - manifest.watermark }, (_, index) => Number(manifest.watermark) + index + 1))
    }
    return candidates
  }

  for (let count = 0; count < 11; count++) await generation()
  assert.equal(await covered(), null)
  await generation()
  await generation()
  // The oldest of the twelve is the second generation.
  assert.equal(await covered(), String(2 * perGeneration))
  // An interrupted part leaves everything, and the next one goes on from the oldest record.
  await assert.rejects(transact(async session => { await journal.compact(id, '10', 4, session); throw Error('interrupted') }), /interrupted/)
  assert.equal(await events.countDocuments(), sequence)
  assert.deepEqual([await compact('10', 4), await compact('10', 4), await compact('10', 4), await compact('10', 4)], [4, 4, 2, 0])
  assert.equal(await events.countDocuments(), sequence - 10)
  assert.equal(await recoverable(), 12)
  // What was removed can no longer be replayed by accident.
  await assert.rejects(transact(session => journal.reconcile(id, '9', '1', String(tick), null, session, async () => null)), /Invalid critical-operation history/)

  // Contents of the retired first generation and of a candidate that was never published go. Shared ones stay.
  await store.stage(context(tick + 1), String(sequence), contents(999))
  await collect(null, 256)
  // It could still be published, so nobody touches it yet.
  assert.equal(await manifests.countDocuments(), 13)
  await generation()
  assert.deepEqual([await manifests.countDocuments(), await chunks.countDocuments()], [13, 12 + 1 + 1 + 3])
  let removed = 0, after = null
  do { const part = await collect(after, 4); removed += part.removed; after = part.next } while (after !== null)
  assert.deepEqual([removed, await manifests.countDocuments(), await chunks.countDocuments()], [2, 12, 12 + 3])
  assert.equal(await recoverable(), 12)

  // An owner that lost the world cleans nothing up.
  await assert.rejects(owner.transact(fence + 1, session => journal.compact(id, '20', 100, session)), /Stale simulation owner/)
  // A damaged manifest proves nothing, so its history stays until it is no longer retained.
  const { entries } = await headOf(db), damaged = await manifests.findOne({ _id: entries[5].digest })
  await manifests.updateOne({ _id: damaged._id }, { $set: { watermark: '999' } })
  await assert.rejects(covered(), /checksum/)
  await manifests.replaceOne({ _id: damaged._id }, damaged)

  let most = { events: 0, chunks: 0, manifests: 0 }
  for (let count = 0; count < 40; count++) {
    await generation()
    await compact(await covered(), 500)
    await collect(null, 256)
    most = { events: Math.max(most.events, await events.countDocuments()), chunks: Math.max(most.chunks, await chunks.countDocuments()),
      manifests: Math.max(most.manifests, await manifests.countDocuments()) }
  }
  t.diagnostic(`${sequence} operations in ${tick} checkpoints left at most ${JSON.stringify(most)}`)
  assert.deepEqual(most, { events: 11 * perGeneration, chunks: 12 + 3, manifests: 12 })
  assert.equal(await recoverable(), 12)
})
