const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const test = require('node:test')
const { MongoClient } = require('mongodb')
const { QualificationRegion, seedQualificationRegion } = require('../dist/checkpoint-qualification/region')

const uri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
const region = 'synthetic-track'

async function fixture(t) {
  // This test drops its UUID-scoped database and only accepts a local fixture.
  const address = new URL(uri)
  assert.equal(address.protocol, 'mongodb:')
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname))
  const dbName = 'salimon_checkpoint_' + randomUUID().replaceAll('-', '')
  const clients = []
  const connect = async () => {
    const client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 1_000, readPreference: 'primary',
    })
    clients.push(client)
    await client.connect()
    return client
  }
  t.after(async () => {
    const cleanup = new MongoClient(uri, { serverSelectionTimeoutMS: 1_000 })
    try { await cleanup.db(dbName).dropDatabase() }
    finally { await Promise.all([cleanup, ...clients].map(client => client.close())) }
  })
  const admin = (await connect()).db(dbName)
  const hello = await admin.command({ hello: 1 })
  assert.ok(hello.setName && hello.isWritablePrimary)
  const clock = { ms: 0 }
  await seedQualificationRegion(admin, region, clock.ms)
  const instance = async beforeSwap => {
    const client = await connect()
    return { client, process: new QualificationRegion(client.db(dbName), region, () => clock.ms, beforeSwap) }
  }
  const head = () => admin.collection('qualification_heads').findOne({ _id: region })
  const checkpoints = admin.collection('qualification_checkpoints')
  return { admin, clock, instance, head, checkpoints }
}

test('simultaneous acquisition admits and advances exactly one instance', async t => {
  const { clock, instance, head } = await fixture(t)
  const [{ process: a }, { process: b }] = await Promise.all([instance(), instance()])
  const recovered = await Promise.all([a.recover(), b.recover()])
  assert.equal(recovered.filter(result => result.kind === 'active').length, 1)
  assert.equal(recovered.filter(result => result.reason === 'ownership').length, 1)
  clock.ms = 100
  const steps = await Promise.all([a.pulse(), b.pulse()])
  assert.equal(steps.filter(result => result.kind === 'active').length, 1)
  assert.equal(steps.find(result => result.kind === 'active').tick, '6')
  assert.equal((await head()).fence, 1)
})

test('two owners contend, and a delayed old candidate cannot publish after failover', async t => {
  const { clock, instance, head, checkpoints } = await fixture(t)
  let delay = false, entered, release
  const candidateReady = new Promise(resolve => { entered = resolve })
  const barrier = new Promise(resolve => { release = resolve })
  const { process: old } = await instance(async () => {
    if (delay) {
      entered()
      await barrier
    }
  })
  const { process: peer } = await instance()
  const initial = await old.recover()
  assert.equal(initial.kind, 'active')
  assert.equal(initial.fence, 1)
  assert.deepEqual(await peer.recover(), { kind: 'suspended', reason: 'ownership' })
  for (let second = 1; second < 5; second++) {
    clock.ms = second * 1_000
    const result = await old.pulse()
    assert.equal(result.tick, String(second * 60))
    assert.equal(result.publication, 'not-due')
  }
  const initialHead = (await head()).head
  delay = true
  clock.ms = 5_000
  const pending = old.pulse()
  await Promise.race([candidateReady, pending.then(() => assert.fail('Publication never reached barrier'))])
  try {
    assert.equal((await head()).head, initialHead)
    assert.equal((await checkpoints.findOne({ fence: 1, tick: '300' })).offsetMm, '300')
    clock.ms = 7_000
    const recovered = await peer.recover()
    assert.equal(recovered.kind, 'active')
    assert.equal(recovered.fence, 2)
    assert.equal(recovered.tick, '0')
    const published = await head()
    assert.equal((await checkpoints.findOne({ _id: published.head })).fence, 2)
    release()
    assert.deepEqual(await pending, { kind: 'suspended', reason: 'ownership' })
    assert.equal((await head()).head, published.head)
    assert.equal((await checkpoints.findOne({ fence: 1, tick: '300' })).published, undefined)
    assert.deepEqual(await old.pulse(), { kind: 'suspended', reason: 'inactive' })
    clock.ms = 7_050
    assert.equal((await peer.pulse()).tick, '3')
  } finally { release() }
})

test('deleting or corrupting a verified candidate before publication preserves the old head and age', async t => {
  const { clock, instance, head, checkpoints } = await fixture(t)
  let fault
  const { process: owner } = await instance(async () => {
    if (!fault) return
    const candidate = await checkpoints.findOne({ capturedMs: clock.ms, published: { $exists: false } })
    assert.ok(candidate)
    if (fault === 'delete') await checkpoints.deleteOne({ _id: candidate._id })
    else await checkpoints.updateOne({ _id: candidate._id }, { $set: { offsetMm: '999' } })
  })
  assert.equal((await owner.recover()).publication, 'verified')
  const original = await head()
  for (let second = 1; second <= 15; second++) {
    clock.ms = second * 1_000
    fault = second === 5 ? 'delete' : second === 10 ? 'corrupt' : undefined
    const result = await owner.pulse()
    assert.equal(result.kind, 'active')
    if (fault) {
      assert.equal(result.publication, 'failed')
      assert.equal(result.verifiedAtMs, 0)
      const current = await head()
      assert.deepEqual([current.head, current.headDigest, current.previous],
        [original.head, original.headDigest, original.previous])
    } else if (second < 15) {
      assert.equal(result.publication, 'not-due')
    }
    if (second === 15) assert.equal(result.publication, 'verified')
  }
  assert.equal(await checkpoints.countDocuments({ capturedMs: 5_000 }), 0)
  assert.equal((await checkpoints.findOne({ capturedMs: 10_000 })).published, undefined)
  const current = await head()
  const durable = await checkpoints.findOne({ _id: current.head })
  assert.equal(durable.digest, current.headDigest)
  assert.equal(durable.published, true)
  assert.equal(durable.tick, '900')
})

test('cadence follows active ticks and checkpoint-only storage loss suspends at 30 seconds verified age', async t => {
  const { admin, clock, instance, head, checkpoints } = await fixture(t)
  const { process: owner } = await instance()
  assert.equal((await owner.recover()).publication, 'verified')
  for (const ms of [17, 1000, 1999, 2999, 3999, 4999]) {
    clock.ms = ms
    const result = await owner.pulse()
    assert.equal(result.tick, String(Math.floor(ms * 60 / 1000)))
    assert.equal(result.publication, 'not-due')
  }
  clock.ms = 5_000
  assert.equal((await owner.pulse()).publication, 'verified')
  const before = await head()
  assert.equal(before.previous.length, 2)
  assert.equal((await checkpoints.findOne({ _id: before.head })).tick, '300')

  // Keep head/lease storage healthy, but force real Mongo write rejection on the candidate collection.
  await admin.command({ collMod: 'qualification_checkpoints', validator: { blocked: { $exists: true } } })
  for (let ms = 6_000; ms <= 34_999; ms = Math.min(ms + 1_000, 34_999)) {
    clock.ms = ms
    const result = await owner.pulse()
    assert.equal(result.kind, 'active')
    assert.equal(result.verifiedAtMs, 5_000)
    assert.equal(result.publication, ms % 5_000 === 0 ? 'failed' : 'not-due')
    if (ms === 34_999) assert.equal(result.tick, '2099')
    if (ms === 34_999) break
  }
  clock.ms = 35_000
  assert.deepEqual(await owner.pulse(), { kind: 'suspended', reason: 'stale' })
  assert.equal((await head()).head, before.head)
  assert.equal((await owner.recover()).kind, 'suspended')
  assert.equal((await head()).head, before.head)
  await admin.command({ collMod: 'qualification_checkpoints', validator: {} })
  const recovered = await owner.recover()
  assert.equal(recovered.kind, 'active')
  assert.equal(recovered.tick, '300')
  assert.equal(recovered.offsetMm, '300')
  assert.equal(recovered.verifiedAtMs, 35_000)
  t.diagnostic('verified tick 300 at 5 s; active tick 2099 before suspension; exact recovery to tick 300 at 35 s')
})

test('lost connection, new instance, forward gap and backward clock do not invent elapsed ticks', async t => {
  const { clock, instance, head } = await fixture(t)
  const { client, process: original } = await instance()
  assert.equal((await original.recover()).kind, 'active')
  for (let second = 1; second <= 6; second++) {
    clock.ms = second * 1_000
    assert.equal((await original.pulse()).tick, String(second * 60))
  }
  const saved = (await head()).head
  await client.close()
  clock.ms = 6_500
  assert.deepEqual(await original.pulse(), { kind: 'suspended', reason: 'storage' })
  assert.equal((await head()).head, saved)
  const { process: restarted } = await instance()
  clock.ms = 8_000
  assert.equal((await restarted.recover()).tick, '300')
  clock.ms = 9_001
  assert.deepEqual(await restarted.pulse(), { kind: 'suspended', reason: 'clock' })
  assert.equal((await restarted.recover()).tick, '300')
  clock.ms = 9_000
  assert.deepEqual(await restarted.pulse(), { kind: 'suspended', reason: 'clock' })
  assert.deepEqual(await restarted.recover(), { kind: 'suspended', reason: 'checkpoint' })
  clock.ms = 9_002
  assert.equal((await restarted.recover()).tick, '300')
})

test('missing and malformed checkpoint records block recovery without resetting the region', async t => {
  const { admin, clock, instance, head, checkpoints } = await fixture(t)
  const { process: owner } = await instance()
  assert.equal((await owner.recover()).kind, 'active')
  const saved = (await head()).head
  const original = await checkpoints.findOne({ _id: saved })
  for (const patch of [{ schemaVersion: 9 }, { catalog: 'wrong' }, { offsetMm: '11' }, { digest: 'wrong' }]) {
    await checkpoints.updateOne({ _id: saved }, { $set: patch })
    assert.deepEqual(await owner.recover(), { kind: 'suspended', reason: 'checkpoint' })
    assert.equal((await head()).head, saved)
    assert.deepEqual(await owner.pulse(), { kind: 'suspended', reason: 'inactive' })
    await checkpoints.replaceOne({ _id: saved }, original)
  }
  const heads = admin.collection('qualification_heads')
  await heads.updateOne({ _id: region }, { $set: { headDigest: 'wrong' } })
  assert.deepEqual(await owner.recover(), { kind: 'suspended', reason: 'checkpoint' })
  await heads.updateOne({ _id: region }, { $set: { headDigest: original.digest } })
  await checkpoints.deleteOne({ _id: saved })
  clock.ms = 500
  assert.deepEqual(await owner.recover(), { kind: 'suspended', reason: 'checkpoint' })
  assert.equal((await head()).head, saved)
})
