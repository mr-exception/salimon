const assert = require('node:assert/strict')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { openPresence } = require('../../dist/characters/presence.js')
const { openLootRecovery } = require('../../dist/loot/physical-recovery.js')
const { openWreckBoarding } = require('../../dist/wrecks/boarding.js')
const { frame, fixture } = require('../characters/fixture.cjs')
const { fixturePorts, setup } = require('../characters/pod-binding-fixture.cjs')

const wreckId = 'wreck-a'
const rotation = [0, 0, Math.SQRT1_2, Math.SQRT1_2]
const wreck = { ...frame('open-space', 'orbit'), position: [10, 20, 30], velocity: [10, 2, 1],
  angularVelocity: [0, 0, 2], orientation: rotation, gravityModelId: 'orbit-gravity' }
const avatar = { ...wreck, position: [10, 23, 30], velocity: [4, 3, 1], angularVelocity: [0, 0, 3] }
const expectVector = (actual, expected) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-12))

async function scenario(t) {
  const env = await setup(t, fixture)
  const { db, seed, context, runs } = env
  const admitted = (id, letter = 'a') => ({ ...context(id, letter), sessionId: 'live-' + letter })
  const runFor = (letter = 'a') => db.collection('characters').findOne({ _id: 'run-' + letter })
  for (const letter of ['a', 'b']) {
    await seed(letter, 'online')
    const expiresAt = new Date(Date.now() + 60000)
    await db.collection('accounts').insertOne({ _id: 'account-' + letter, status: 'active', verificationDeadline: expiresAt })
    await db.collection('sessions').insertOne({ _id: 'live-' + letter, accountId: 'account-' + letter, expiresAt })
    await runs.execute({ ...context('position', letter), intent: { kind: 'position' } }, async records => {
      const run = await records.setFrame(await records.run('run-' + letter), avatar)
      await openPresence(db).change(run, null, { state: 'online', sessionId: 'live-' + letter }, records.session)
      return { positioned: true }
    })
  }
  await db.collection('wreck_custody').insertOne({ _id: wreckId, version: 1, regionId: 'outpost',
    pose: wreck, navigation: 'permanently-disabled' })
  await db.collection('fixture_passages').insertOne({ _id: 'passage', mode: 'eva', stationKeeping: true,
    reachable: true, clear: true, aligned: true, supported: true, hazardPermitsCrossing: true, maxRelativeSpeed: 1.1 })
  const storage = { _id: 'stock', version: 1, wreckId, frame: frame('wreck-local', wreckId),
    tick: { tick: '2', fence: 1 }, items: { mineral: 1 }, equipment: [], grams: 1000 }
  await db.collection('character_loot_outcomes').insertOne(storage)
  function service(database = db, rejectCommit = false, afterPassage) {
    return openWreckBoarding(database, { ...fixturePorts(database),
      async resolvePassage(run, target, passageId, tick, session) {
        const passage = await database.collection('fixture_passages').findOneAndUpdate({ _id: passageId },
          { $inc: { reads: 1 } }, { session, returnDocument: 'after' })
        const proof = passage && { ...passage, passageId, wreckId: target._id, tick, avatar: run.frame, wreck: target.pose }
        await afterPassage?.()
        return proof
      },
      async commitMotion(run, destination, motion, tick, session) {
        await database.collection('fixture_motion').insertOne({ _id: run._id, destination, motion, tick }, { session })
        return !rejectCommit
      },
    })
  }
  const recovery = openLootRecovery(db, { ...fixturePorts(db),
    async resolveReach(_run, loot, ctx) { return { frame: loot.frame, tick: ctx.tick } },
  })
  const request = async (letter = 'a') => ({ runId: 'run-' + letter, wreckId, passageId: 'passage',
    presenceRevision: 0, runRevision: (await runFor(letter)).revision })
  return { ...env, admitted, request, runFor, service, storage, recovery }
}

test('boarding preserves motion in a translating, rotating wreck frame and exact stock through concurrent recovery', async t => {
  const { db, uri, name, admitted, request, runFor, service, recovery } = await scenario(t)
  const take = async letter => ({ runId: 'run-' + letter, lootId: 'stock', lootRevision: 0,
    presenceRevision: 0, carriedRevision: (await runFor(letter)).carried.revision, item: { definitionId: 'mineral', count: 1 } })
  await assert.rejects(recovery.inspect(admitted('scan'), await take('a')), /must be aboard/)
  await assert.rejects(recovery.take(admitted('remote'), await take('a')), /must be aboard/)
  const wanted = await request()
  const original = await runFor()
  const first = await service().board(admitted('board'), wanted)
  const second = await service().board(admitted('board-b', 'b'), await request('b'))
  assert.equal(second.frame.supportId, wreckId)
  assert.equal(first.frame.kind, 'wreck-local')
  expectVector(first.frame.position, [3, 0, 0])
  expectVector(first.motion.velocity, [1, 0, 0])
  expectVector(first.motion.angularVelocity, [0, 0, 1])
  expectVector(first.motion.orientation, [0, 0, 0, 1])
  assert.deepEqual((await runFor()).carried, original.carried)
  assert.equal((await runFor()).ownedShipId, original.ownedShipId)
  assert.equal((await recovery.inspect(admitted('inspect'), await take('a'))).grams, 1000)

  const race = await Promise.allSettled(['a', 'b'].map(async letter => recovery.take(admitted('take', letter), await take(letter))))
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1)
  assert.match(race.find(result => result.status === 'rejected').reason.message, /loot unavailable|revision changed/i)
  const count = async letter => (await runFor(letter)).carried.inventory.items?.mineral ?? 0
  assert.equal(await count('a') + await count('b'), 1)
  assert.equal((await db.collection('character_loot_outcomes').findOne({ _id: 'stock' })).recovery.remaining.grams, 0)

  const replacement = new MongoClient(uri)
  t.after(() => replacement.close())
  assert.deepEqual(await service(replacement.db(name)).board(admitted('board'), wanted), first)
  assert.equal(await db.collection('fixture_motion').countDocuments(), 2)
  assert.deepEqual((await db.collection('wreck_custody').findOne({ _id: wreckId })).pose, wreck)
})

test('lost target, changed passage, hazards and late publication failure keep the prior avatar anchor', async t => {
  const { db, admitted, request, runFor, service } = await scenario(t)
  const wanted = await request()
  const before = await runFor()
  const passages = db.collection('fixture_passages')
  const original = await passages.findOne({ _id: 'passage' })
  for (const field of ['reachable', 'clear', 'aligned', 'supported', 'stationKeeping', 'hazardPermitsCrossing']) {
    await passages.replaceOne({ _id: original._id }, { ...original, [field]: false })
    await assert.rejects(service().board(admitted(field), wanted), /No verified wreck passage/)
  }
  await passages.replaceOne({ _id: original._id }, { ...original, maxRelativeSpeed: 0.9 })
  await assert.rejects(service().board(admitted('speed'), wanted), /relative speed exceeded/)
  await passages.replaceOne({ _id: original._id }, original)
  await assert.rejects(service(db, true).board(admitted('failed'), wanted), /checkpoint changed/)
  assert.equal(await db.collection('fixture_motion').countDocuments(), 0)
  await db.collection('wreck_custody').deleteOne({ _id: wreckId })
  await assert.rejects(service().board(admitted('lost'), wanted), /Wreck unavailable/)
  assert.deepEqual(await runFor(), before)
  assert.equal(await db.collection('character_operation_receipts').countDocuments({ 'command.intent.kind': 'board-wreck' }), 0)
})


for (const change of ['loss', 'motion']) {
  test(`target ${change} after passage resolution cannot publish boarding`, async t => {
    const { db, admitted, request, runFor, service } = await scenario(t)
    const wanted = await request()
    const before = await runFor()
    const targets = db.collection('wreck_custody')
    let mutations = 0
    const boarding = service(db, false, async () => {
      if (mutations++) return
      const result = change === 'loss' ? await targets.deleteOne({ _id: wreckId }) :
        await targets.updateOne({ _id: wreckId }, { $set: { 'pose.position': [10, 21, 30] } })
      assert.equal(result.deletedCount ?? result.modifiedCount, 1)
    })
    await assert.rejects(boarding.board(admitted('stale-target'), wanted), /Wreck unavailable|Boarding target changed/)
    assert.equal(mutations, 1)
    assert.deepEqual(await runFor(), before)
    assert.equal(await db.collection('fixture_motion').countDocuments(), 0)
    assert.equal(await db.collection('character_operation_receipts').countDocuments({ 'command.intent.kind': 'board-wreck' }), 0)
  })
}
