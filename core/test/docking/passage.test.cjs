const assert = require('node:assert/strict')
const { test } = require('node:test')
const { frame, fixture } = require('../characters/fixture.cjs')
const { setup } = require('../characters/pod-binding-fixture.cjs')
const { openPresence } = require('../../dist/characters/presence')
const { openDockLatch } = require('../../dist/docking/latch')
const { openDockPassage } = require('../../dist/docking/passage')

function unforcedRelease(tick, link) {
  const state = { version: 1, kind: 'open-space', regionId: link.regionId, supportId: 'fixture-inertial',
    gravityModelId: 'fixture-gravity', position: [0, 0, 0], velocity: [9, 0, 0],
    angularVelocity: [0, 0, 0.2], orientation: [0, 0, 0, 1] }
  const source = { ...state, position: [0, 0, 4] }
  const target = { ...state, position: [0, 0, -4] }
  return { tick, passageClear: true,
    source: { bodyId: link.source.bodyId, attached: source, detached: structuredClone(source) },
    target: { bodyId: link.target.bodyId, attached: target, detached: structuredClone(target) } }
}

test('a ship-to-ship crossing needs a live passage and commits the anchor and motion together', async t => {
  const { db, seed, context, runs, authority } = await setup(t, fixture)
  await seed('a', 'online')
  const expiresAt = new Date(Date.now() + 60000)
  await db.collection('accounts').insertOne({ _id: 'account-a', status: 'active', verificationDeadline: expiresAt })
  await db.collection('sessions').insertOne({ _id: 'live-a', accountId: 'account-a', expiresAt })
  await runs.execute({ ...context('setup-passage', 'a'), intent: { kind: 'test' } }, async records => {
    const run = await records.setFrame(await records.run('run-a'), frame('ship-local', 'ship-a'))
    await openPresence(db).change(run, null, { state: 'online', sessionId: 'live-a' }, records.session)
    return { positioned: true }
  })
  const actor = operationId => ({ ...context(operationId, 'a'), sessionId: 'live-a' })
  const readRun = () => db.collection('characters').findOne({ _id: 'run-a' })
  const before = await readRun()
  const docking = openDockLatch(db, { ...authority(db),
    async resolveContact({ regionId, tick }, { source, target }) {
      const body = { version: 1, kind: 'open-space', regionId, supportId: 'fixture-inertial',
        gravityModelId: 'fixture-gravity', position: [0, 0, 0], velocity: [8, 0, 0],
        angularVelocity: [0, 0, 0.2], orientation: [0, 0, 0, 1] }
      const mount = { body, tick, localOffsetM: [0, 0, 0], localUp: [0, 1, 0],
        operational: true, occupied: false, interfaceId: 'fixture-port' }
      return { source: { ...mount, ...source, bodyKind: 'ship', localOutward: [1, 0, 0] },
        target: { ...mount, ...target, bodyKind: 'ship', localOutward: [-1, 0, 0] }, passageId: 'passage-fixture',
        limits: { separationM: 0, relativeSpeedMps: 0, relativeRotationRadS: 0, axisErrorRad: 0, rollErrorRad: 0 } }
    },
    async installConstraint(_context, link, session) {
      await db.collection('fixture_dock_constraints').insertOne({ _id: link._id }, { session })
      return true
    },
    async resolveRelease({ tick }, link) {
      return unforcedRelease(tick, link)
    },
    async releaseConstraint(_context, link, _release, session) {
      return (await db.collection('fixture_dock_constraints').deleteOne({ _id: link._id }, { session })).deletedCount === 1
    },
  })
  const link = await docking.latch(context('latch', 'a'), {
    source: { bodyId: 'ship-a', portId: 'port-a' }, target: { bodyId: 'ship-b', portId: 'port-b' },
  })
  const wanted = { runId: before._id, dockId: link._id, passageId: link.passageId,
    runRevision: before.revision, presenceRevision: 0 }
  let clear = false
  const passages = openDockPassage(db, { ...authority(db),
    async cross(_context, _link, _run, session) {
      await db.collection('fixture_passage_motion').insertOne({ _id: 'crossing' }, { session })
      return clear ? frame('ship-local', 'ship-b') : null
    },
  })
  await assert.rejects(passages.traverse(actor('blocked'), wanted), /No verified physical crossing/)
  assert.deepEqual(await readRun(), before)
  assert.equal(await db.collection('fixture_passage_motion').countDocuments(), 0)
  clear = true
  const result = await passages.traverse(actor('cross'), wanted)
  assert.equal(result.frame.supportId, 'ship-b')
  assert.equal((await readRun()).ownedShipId, before.ownedShipId)
  assert.deepEqual(await passages.traverse(actor('cross'), wanted), result)
  await docking.undock(context('release', 'a'), wanted.dockId)
  await assert.rejects(passages.traverse(actor('undocked'), { ...wanted, runRevision: result.runRevision }), /passage unavailable/)
  assert.equal(await db.collection('fixture_passage_motion').countDocuments(), 1)
})
