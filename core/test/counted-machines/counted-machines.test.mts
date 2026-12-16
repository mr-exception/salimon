import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { freshEquipment } from '../../../client/src/equipment.ts'
import { freshBench } from '../../../client/src/gearBench.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../client/src/resourceCatalog.ts'
import { resourceLedgerMass } from '../../../client/src/resourceLedger.ts'
import { FABRICATOR_RECIPE_ID, FABRICATOR_TICKS, FABRICATOR_WATTS, MARKER_KIT_ID, freshFabricator } from '../../../client/src/scoutFabricator.ts'
import { settleCountedMachineTick, type CountedMachineSnapshot } from '../../../client/src/countedMachineSettlement.ts'
import { CountedMachineFixture, seedCountedMachineFixture } from './counted-machines.mts'
import { localClient, QualificationRegion, seedQualificationRegion } from '../flight-program/offline-fixture.mts'

const sources = { ore: { id: 'ore', resourceId: 'mineral', remainingCount: 4 },
  plant: { id: 'plant', resourceId: 'biomass', remainingCount: 1 } }
const profile: Parameters<typeof seedCountedMachineFixture>[2] = {
  config: { items: WHOLE_ITEM_CATALOG, stores: {}, maxGenerationWatts: 10_000, fabricatorPriority: 0, benchPriority: 1,
    sources },
  requestsByTick: { 1: [
    { consumerId: 'pod', eligibility: 'life-support', priority: 9, watts: 6000, shortage: 'pause' },
    { consumerId: 'flight', eligibility: 'flight', priority: 2, watts: 500, shortage: 'pause' },
  ] },
}
const recipeId = 'module:radiation:t2'
const initial: CountedMachineSnapshot = {
  shipId: 'ship:scout', tick: 0, power: { version: 1, revision: 0, capacityQ: 20_000,
    freeQ: 5000, safetyQ: 1000, safetyTargetQ: 1000, reservations: [{ consumerId: 'flight', remainingQ: 500 }] },
  ledger: { revision: 5, inventory: { capacityGrams: 10_000, capacitySlots: 12, items: {}, quantities: {}, equipment: freshEquipment() },
    stores: {}, sources: { ore: { ...sources.ore, remainingCount: 0 }, plant: { ...sources.plant, remainingCount: 0 } },
    coreFuel: [{ itemId: 'mineral', generatedJ60: 29_988_000n }, null, null, null, null], convertedGrams: {},
    fabricator: { ...freshFabricator(), started: 1, job: { id: 1, recipeId: FABRICATOR_RECIPE_ID,
      reservedGrams: 1000, remainingTicks: 1, powerPaused: false } },
    bench: { ...freshBench(), started: 1, job: { id: 1, recipeId, remainingTicks: 1, powerPaused: false } } },
}
const grams = (state: CountedMachineSnapshot) => resourceLedgerMass(state.ledger, state.shipId, true, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG).shipGrams

async function replicaFixture(t: TestContext) {
  const client = localClient(), peer = localClient()
  const name = `salimon_counted_machine_${randomUUID().replaceAll('-', '')}`
  const db = client.db(name), peerDb = peer.db(name)
  t.after(async () => {
    try { await peerDb.dropDatabase() } finally { await Promise.all([client.close(), peer.close()]) }
  })
  const hello = await db.command({ hello: 1 })
  assert.ok(hello.setName && hello.isWritablePrimary)
  return { name, client, db, peerDb }
}

test('fenced counted machines reconcile verified elapsed ticks, rollback and restart without duplicate work or claims', async t => {
  const { db, peerDb } = await replicaFixture(t)
  for (const region of ['online', 'disconnected']) {
    await seedQualificationRegion(db, region, 0)
    await seedCountedMachineFixture(db, region, profile, initial)
  }
  const time = { ms: 0 }
  const onlineClock = new QualificationRegion(db, 'online', () => time.ms)
  const disconnectedClock = new QualificationRegion(db, 'disconnected', () => time.ms)
  assert.equal((await onlineClock.recover()).kind, 'active')
  assert.equal((await disconnectedClock.recover()).kind, 'active')
  const online = new CountedMachineFixture(db, 'online', onlineClock, profile)
  let fail = false
  const disconnected = new CountedMachineFixture(db, 'disconnected', disconnectedClock, profile, () => {
    if (fail) throw Error('Simulated failure before Mongo commit')
  })
  assert.deepEqual(await online.pulse(), { snapshot: initial, receipts: [] })
  assert.deepEqual(await disconnected.pulse(), { snapshot: initial, receipts: [] })
  fail = true
  time.ms = 17
  const tick1 = await online.pulse()
  assert.equal(tick1.snapshot.ledger.fabricator.job?.powerPaused, true)
  assert.equal(tick1.snapshot.ledger.bench.job?.powerPaused, true)
  assert.equal(tick1.snapshot.power.safetyQ, 1000)
  assert.equal(tick1.snapshot.power.freeQ, 9000)
  assert.deepEqual(tick1.receipts[0]?.grants.map(grant => [grant.consumerId, grant.fromSafetyQ, grant.fromFlightQ]),
    [['pod', 1000, 0], ['fabricator', 0, 0], ['gear-bench', 0, 0], ['flight', 0, 500]])
  time.ms = 34
  const tick2 = await online.pulse()
  const oldSample = await disconnectedClock.pulse()
  assert.equal(oldSample.kind, 'active')
  await assert.rejects(disconnected.publish(oldSample), /before Mongo commit/)
  assert.deepEqual((await disconnected.read()).snapshot, initial)
  fail = false
  const replay = await disconnected.publish(oldSample)
  assert.deepEqual(replay.snapshot, tick2.snapshot)
  assert.deepEqual(replay.receipts, [...tick1.receipts, ...tick2.receipts])
  assert.deepEqual(replay.receipts.map(receipt => [receipt.generatedQ, receipt.spentQ]), [[10000, 6500], [2000, 7000]])
  assert.deepEqual(replay.snapshot.ledger.convertedGrams, { mineral: 1000 })
  assert.equal(grams(replay.snapshot), grams(initial) - 2500)
  assert.deepEqual(await disconnected.publish(oldSample), replay)

  time.ms = 2100
  const successor = new QualificationRegion(peerDb, 'disconnected', () => time.ms)
  assert.equal((await successor.recover()).kind, 'active')
  let failClaim = false
  const restarted = new CountedMachineFixture(peerDb, 'disconnected', successor, profile, () => {
    if (failClaim) throw Error('Simulated claim failure before Mongo commit')
  })
  await assert.rejects(disconnected.publish(oldSample), /fence lost/)
  await assert.rejects(disconnected.resume(oldSample), /Unverified counted machine recovery anchor/)
  assert.deepEqual(await restarted.pulse(), replay) // Recovery did not invent ticks during the authority gap.
  time.ms = 2134
  const beforeClaim = await restarted.pulse()
  assert.deepEqual(beforeClaim, replay)
  const operations = db.collection('qualification_counted_claim_receipts')
  const fabClaim = { operationId: 'claim:fab:1', machine: 'fabricator', jobId: 1, expectedRevision: beforeClaim.snapshot.ledger.revision } as const
  failClaim = true
  await assert.rejects(restarted.pulse(fabClaim), /claim failure/)
  assert.deepEqual(await restarted.read(), beforeClaim)
  assert.equal(await operations.countDocuments(), 0)
  failClaim = false
  const sample = await successor.pulse()
  assert.equal(sample.kind, 'active')
  const [fab, duplicate] = await Promise.all([
    restarted.publish(sample, fabClaim), restarted.publish(sample, fabClaim),
  ])
  assert.deepEqual(fab, duplicate)
  assert.equal(fab.committedRevision, fabClaim.expectedRevision + 1)
  assert.equal(await operations.countDocuments(), 1)
  const afterFab = await restarted.read()
  await assert.rejects(restarted.pulse({ ...fabClaim, machine: 'bench' }), /conflicts with committed intent/)
  await assert.rejects(restarted.pulse({ ...fabClaim, operationId: 'new-stale-operation' }), /Stale or unsettled/)
  assert.deepEqual(await restarted.read(), afterFab)
  assert.equal(await operations.countDocuments(), 1)
  const benchClaim = { operationId: 'claim:bench:1', machine: 'bench', jobId: 1,
    expectedRevision: fab.committedRevision } as const
  await assert.rejects(disconnected.publish(oldSample, benchClaim), /fence lost/)
  assert.equal(await operations.countDocuments(), 1)
  await assert.rejects(async () => {
    await restarted.pulse(benchClaim)
    throw Error('Simulated client disconnect before claim response arrived')
  }, /client disconnect/)
  const claimed = await restarted.read()
  await assert.rejects(restarted.pulse({ ...benchClaim, operationId: 'claim:bench:already-taken',
    expectedRevision: claimed.snapshot.ledger.revision }), /Stale bench claim/)
  assert.deepEqual(await restarted.read(), claimed)
  assert.equal(await operations.countDocuments(), 2)
  assert.equal(claimed.snapshot.ledger.inventory.items[MARKER_KIT_ID], 1)
  assert.equal(claimed.snapshot.ledger.inventory.equipment?.instances.filter(gear => gear.definitionId === recipeId).length, 1)
  assert.equal(grams(claimed.snapshot), grams(replay.snapshot))
  assert.deepEqual(claimed.snapshot.power, replay.snapshot.power)
  time.ms = 2150
  const continued = await restarted.pulse()
  // A caller that missed the first reply reconnects through a fresh owner and client.
  time.ms = 32_500
  await assert.rejects(restarted.pulse(benchClaim), /Machine clock suspended: stale/)
  assert.deepEqual(await restarted.read(), continued)
  assert.equal(await operations.countDocuments(), 2)
  const recoveredClock = new QualificationRegion(db, 'disconnected', () => time.ms)
  const recoverySample = await recoveredClock.recover()
  assert.equal(recoverySample.kind, 'active')
  assert.equal(recoverySample.tick, '0') // The region reanchors; durable machine custody remains at tick 3.
  const recovered = new CountedMachineFixture(db, 'disconnected', recoveredClock, profile)
  await assert.rejects(recovered.publish({ ...recoverySample, tick: '4' }), /fence lost/)
  assert.deepEqual(await recovered.pulse(fabClaim), fab)
  const bench = await recovered.pulse(benchClaim)
  assert.equal(bench.committedRevision, fab.committedRevision + 1)
  assert.equal(bench.tick, beforeClaim.snapshot.tick)
  assert.equal(bench.fence, sample.fence)
  assert.deepEqual(await recovered.pulse(benchClaim), bench)
  assert.deepEqual(await recovered.read(), continued)
  assert.equal(await operations.countDocuments(), 2)
  assert.deepEqual(continued.receipts.map(receipt => [receipt.tick, receipt.generatedQ, receipt.spentQ]), [[3, 0, 0]])

  // A head referencing unverified source data cannot reopen the qualification clock.
  const head = await db.collection<{ _id: string; head: string }>('qualification_heads').findOne({ _id: 'disconnected' })
  assert.ok(head)
  const tampered = await db.collection<{ _id: string; catalog: string }>('qualification_checkpoints')
    .updateOne({ _id: head.head }, { $set: { catalog: 'unverified-catalog' } })
  assert.equal(tampered.modifiedCount, 1)
  time.ms += 2_100
  const blockedClock = new QualificationRegion(peerDb, 'disconnected', () => time.ms)
  assert.deepEqual(await blockedClock.recover(), { kind: 'suspended', reason: 'checkpoint' })
  const blocked = new CountedMachineFixture(peerDb, 'disconnected', blockedClock, profile)
  await assert.rejects(blocked.pulse(), /Machine clock suspended: inactive/)
  assert.deepEqual(await blocked.read(), continued)
  assert.equal(await operations.countDocuments(), 2)
})

test('authority outage blocks counted settlement when the recovered region checkpoint is ahead', async t => {
  const { client, db, peerDb } = await replicaFixture(t)
  const region = 'outage'
  const time = { ms: 0 }
  await seedQualificationRegion(db, region, time.ms)
  await seedCountedMachineFixture(db, region, profile, { ...initial, ledger: { ...initial.ledger,
    coreFuel: [{ itemId: 'mineral', generatedJ60: 0n }, null, null, null, null],
    fabricator: { ...initial.ledger.fabricator, job: { ...initial.ledger.fabricator.job!, remainingTicks: FABRICATOR_TICKS } },
  } })
  const authority = new QualificationRegion(db, region, () => time.ms)
  assert.equal((await authority.recover()).kind, 'active')
  const machines = new CountedMachineFixture(db, region, authority, profile)
  await machines.pulse() // Bind the original fence at the committed tick.
  for (const ms of [1000, 2000, 3000, 4000, 4999]) {
    time.ms = ms
    await machines.pulse()
  }
  const beforeClaim = await machines.read()
  assert.equal(beforeClaim.snapshot.tick, 299)
  assert.ok((beforeClaim.snapshot.ledger.coreFuel[0]?.generatedJ60 ?? 0n) > 0n)
  assert.equal(beforeClaim.snapshot.ledger.fabricator.job?.powerPaused, false)
  const claim = { operationId: 'claim:bench:1', machine: 'bench', jobId: 1,
    expectedRevision: beforeClaim.snapshot.ledger.revision } as const
  const committed = await machines.pulse(claim)
  const beforeOutage = await machines.read()
  const records = peerDb.collection<{ _id: string }>('qualification_counted_machines', { readConcern: { level: 'majority' } })
  const operations = peerDb.collection('qualification_counted_claim_receipts', { readConcern: { level: 'majority' } })
  const stored = await records.findOne({ _id: region })
  assert.ok(stored)

  // The region publishes tick 300, then loses its authority connection
  // before the counted transaction. The one-tick gap fits the live batch limit.
  time.ms = 5000
  const checkpoint = await authority.pulse()
  assert.equal(checkpoint.kind, 'active')
  assert.equal(checkpoint.publication, 'verified')
  assert.equal(checkpoint.tick, '300')
  await client.close()

  time.ms = 7100
  const successor = new QualificationRegion(peerDb, region, () => time.ms)
  const recovered = await successor.recover()
  assert.equal(recovered.kind, 'active')
  assert.equal(recovered.tick, checkpoint.tick)
  assert.ok(recovered.fence > checkpoint.fence)
  const restarted = new CountedMachineFixture(peerDb, region, successor, profile)
  await assert.rejects(restarted.publish(recovered), /Unverified machine ticks across authority recovery: 299 to 300/)
  time.ms = 7117
  await assert.rejects(restarted.pulse(), /Unverified machine ticks across authority recovery: 299 to 301/)
  assert.deepEqual(await restarted.pulse(claim), committed)
  assert.deepEqual(await restarted.read(), beforeOutage)
  assert.deepEqual(await records.findOne({ _id: region }), stored)
  assert.deepEqual(await operations.find().toArray(), [committed])
})

for (const aligned of [false, true]) {
  test(`prototype resumes committed machine custody after a process outage (${aligned ? 'aligned' : 'one-tick gap'})`,
    { timeout: 15_000 }, async t => {
      const { name, db } = await replicaFixture(t)
      const region = 'prototype'
      await seedQualificationRegion(db, region, 0)
      await seedCountedMachineFixture(db, region, profile, { ...initial, ledger: { ...initial.ledger,
        coreFuel: [{ itemId: 'mineral', generatedJ60: 0n }, null, null, null, null],
        fabricator: { ...initial.ledger.fabricator, job: { ...initial.ledger.fabricator.job!, remainingTicks: FABRICATOR_TICKS } },
      } })
      const worker = fork(fileURLToPath(new URL('./resume-crash.mts', import.meta.url)), [], {
        execArgv: ['--experimental-strip-types'], serialization: 'advanced',
      })
      t.after(() => { if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL') })
      const ready = Promise.race([
        once(worker, 'message').then(([message]) => message),
        once(worker, 'exit').then(([code]) => { throw Error(`Authority exited before test checkpoint: ${code}`) }),
      ])
      worker.send({ name, region, profile, aligned })
      const { checkpoint, claim, receipt } = await ready
      const time = { ms: 120_000 } // Deliberately far beyond the old lease and freshness window.
      const clock = new QualificationRegion(db, region, () => time.ms)
      let failResume = false
      const machines = new CountedMachineFixture(db, region, clock, profile, () => {
        if (failResume) throw Error('Simulated failure before resume commit')
      })
      const custody = await machines.read()
      assert.equal(custody.snapshot.tick, aligned ? 300 : 299)
      assert.ok(custody.snapshot.ledger.fabricator.job)
      assert.ok(custody.snapshot.ledger.coreFuel[0])
      const exited = once(worker, 'exit')
      assert.ok(worker.kill('SIGKILL'))
      assert.deepEqual(await exited, [null, 'SIGKILL'])
      await assert.rejects(machines.pulse(), /Machine clock suspended: inactive/)

      const recovered = await clock.recover()
      assert.equal(recovered.kind, 'active')
      assert.equal(recovered.tick, '300')
      assert.ok(recovered.fence > checkpoint.fence)
      await assert.rejects(machines.resume(checkpoint), /Unverified counted machine recovery anchor/)
      if (!aligned) await assert.rejects(machines.publish(recovered), /Unverified machine ticks/)
      failResume = true
      await assert.rejects(machines.resume(recovered), /failure before resume commit/)
      assert.deepEqual(await machines.read(), custody)
      if (!aligned) await assert.rejects(machines.publish(recovered), /Unverified machine ticks/)
      failResume = false
      assert.deepEqual(await machines.resume(recovered), custody)
      assert.deepEqual(await machines.resume(recovered), custody)
      assert.deepEqual(await machines.pulse(claim), receipt)
      assert.deepEqual(await machines.read(), custody)

      // A fresh fixture over the same owner reads the durable binding. No player
      // connection or command is needed to advance the already reserved job.
      time.ms += 17
      const next = new CountedMachineFixture(db, region, clock, profile)
      const advanced = await next.pulse()
      const tick = custody.snapshot.tick + 1
      const expected = settleCountedMachineTick(custody.snapshot, { shipId: custody.snapshot.shipId, tick,
        expectedRevision: custody.snapshot.ledger.revision, otherRequests: profile.requestsByTick[tick] ?? [] }, profile.config)
      const { snapshot, ...grant } = expected
      assert.deepEqual(advanced, { snapshot, receipts: [{ tick, ...grant }] })
      assert.equal(advanced.snapshot.ledger.fabricator.job?.remainingTicks, custody.snapshot.ledger.fabricator.job!.remainingTicks - 1)
      assert.equal(grant.spentQ, FABRICATOR_WATTS)
      assert.ok(grant.generatedQ > 0)
      assert.equal(grams(advanced.snapshot), grams(custody.snapshot))
      assert.deepEqual(await next.pulse(), advanced)
      assert.deepEqual(await next.pulse(claim), receipt)
      assert.equal(await db.collection('qualification_counted_claim_receipts').countDocuments(), 1)
      assert.deepEqual(await next.read(), advanced)
      await assert.rejects(next.resume(recovered), /Unverified counted machine recovery anchor/)
    })
}

test('equal numeric fences cannot authorize a different region’s machine settlement or claim', async t => {
  const { db, peerDb } = await replicaFixture(t)
  const time = { ms: 0 }
  for (const region of ['home', 'other']) await seedQualificationRegion(db, region, time.ms)
  await seedCountedMachineFixture(db, 'home', profile, initial)
  await seedCountedMachineFixture(db, 'other', profile, initial)
  const firstHome = new QualificationRegion(db, 'home', () => time.ms)
  const firstOther = new QualificationRegion(peerDb, 'other', () => time.ms)
  assert.equal((await firstHome.recover()).kind, 'active')
  assert.equal((await firstOther.recover()).kind, 'active')
  const original = new CountedMachineFixture(db, 'home', firstHome, profile)
  await original.pulse()
  time.ms = 34
  const ready = await original.pulse()
  const claim = { operationId: 'claim:fab:1', machine: 'fabricator', jobId: 1,
    expectedRevision: ready.snapshot.ledger.revision } as const
  const receipt = await original.pulse(claim)

  time.ms = 2200
  const home = new QualificationRegion(db, 'home', () => time.ms)
  const other = new QualificationRegion(peerDb, 'other', () => time.ms)
  const homeAnchor = await home.recover()
  const otherAnchor = await other.recover()
  assert.equal(homeAnchor.kind, 'active')
  assert.equal(otherAnchor.kind, 'active')
  assert.equal(homeAnchor.fence, otherAnchor.fence)
  assert.equal(homeAnchor.tick, otherAnchor.tick)
  const correct = new CountedMachineFixture(db, 'home', home, profile)
  const foreign = new CountedMachineFixture(db, 'home', other, profile)
  const otherMachines = new CountedMachineFixture(peerDb, 'other', other, profile)
  await assert.rejects(foreign.resume(otherAnchor), /Unverified counted machine recovery anchor/)
  const custody = await correct.resume(homeAnchor)
  assert.equal(custody.snapshot.tick, 2)
  assert.equal(homeAnchor.tick, '0')
  assert.deepEqual(await correct.publish(homeAnchor, claim), receipt)
  const collection = db.collection<{ _id: string }>('qualification_counted_machines')
  const recordsBefore = await collection.find().sort({ _id: 1 }).toArray()
  const operations = db.collection('qualification_counted_claim_receipts')
  const heads = db.collection('qualification_heads')

  await assert.rejects(foreign.publish(otherAnchor, claim), /clock region mismatch/)
  await assert.rejects(foreign.publish(otherAnchor, { operationId: 'claim:bench:1', machine: 'bench',
    jobId: 1, expectedRevision: custody.snapshot.ledger.revision }), /clock region mismatch/)
  time.ms += 17
  const foreignTick = await other.pulse()
  assert.equal(foreignTick.kind, 'active')
  assert.equal(foreignTick.tick, '1')
  const headsBefore = await heads.find().sort({ _id: 1 }).toArray()
  await assert.rejects(foreign.publish(foreignTick), /clock region mismatch/)
  assert.deepEqual(await heads.find().sort({ _id: 1 }).toArray(), headsBefore)
  assert.deepEqual(await collection.find().sort({ _id: 1 }).toArray(), recordsBefore)
  assert.deepEqual(await operations.find().toArray(), [receipt])
  assert.deepEqual(await otherMachines.read(), { snapshot: initial, receipts: [] })

  const next = await correct.pulse()
  assert.equal(next.snapshot.tick, custody.snapshot.tick + 1)
  assert.deepEqual(await correct.pulse(claim), receipt)
})
