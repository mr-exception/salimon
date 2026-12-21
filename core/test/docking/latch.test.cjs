const assert = require('node:assert/strict')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { openDockLatch } = require('../../dist/docking/latch')
const { fixture, command } = require('../characters/fixture.cjs')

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

test('authorized funded contact latches both ports once and releases only with a verified constraint handoff', async t => {
  const { db, authority, uri, name } = await fixture(t)
  const context = (id, account) => { const { intent, ...rest } = command(id, account); return rest }
  const source = { bodyId: 'ship-a', portId: 'front' }
  const target = { bodyId: 'ship-b', portId: 'ring' }
  const other = { bodyId: 'ship-c', portId: 'front' }
  let funded = false
  let stationTarget = false
  let acceptConstraint = true
  let safeRelease = false
  let injectImpulse = false
  const service = database => openDockLatch(database, {
    ...authority(database),
    async resolveContact({ regionId, tick }, request) {
      if (!funded) return null
      const body = { version: 1, kind: 'open-space', regionId, supportId: 'fixture-inertial',
        gravityModelId: 'fixture-gravity', position: [0, 0, 0], velocity: [8, 0, 0],
        angularVelocity: [0, 0, 0.2], orientation: [0, 0, 0, 1] }
      const mount = { body, tick, localOffsetM: [0, 0, 0], localUp: [0, 1, 0],
        operational: true, occupied: false, interfaceId: 'fixture-port' }
      return { source: { ...mount, ...request.source, bodyKind: 'ship', localOutward: [1, 0, 0] },
        target: { ...mount, ...request.target, bodyKind: stationTarget ? 'station' : 'ship', localOutward: [-1, 0, 0] }, passageId: 'fixture-passage',
        limits: { separationM: 0.01, relativeSpeedMps: 0.01, relativeRotationRadS: 0.01, axisErrorRad: 0.01, rollErrorRad: 0.01 } }
    },
    async installConstraint(_context, link, session) {
      await database.collection('fixture_constraints').insertOne({ _id: link._id }, { session })
      return acceptConstraint
    },
    async resolveRelease({ tick }, link) {
      if (!safeRelease) return null
      const proof = unforcedRelease(tick, link)
      if (injectImpulse) proof.target.detached.velocity[0] += 1
      return proof
    },
    async releaseConstraint(_context, link, _release, session) {
      return safeRelease && (await database.collection('fixture_constraints').deleteOne({ _id: link._id }, { session })).deletedCount === 1
    },
  })
  const docks = service(db)
  const request = { source, target }
  await assert.rejects(docks.latch(context('funding'), request), /No verified funded/)
  await assert.rejects(docks.latch({ ...context('wrong-actor'), actorId: 'wrong' }, request), /not authorized/)
  await assert.rejects(docks.latch({ ...context('stale-fence'), tick: { tick: '2', fence: 2 } }, request),
    /not authorized|Invalid/)

  funded = true
  stationTarget = true
  await assert.rejects(docks.latch(context('station-excluded'), request), /No verified funded/)
  stationTarget = false
  acceptConstraint = false
  await assert.rejects(docks.latch(context('failed'), request), /constraint changed/)
  assert.equal(await db.collection('docking_links').countDocuments(), 0)
  assert.equal(await db.collection('docking_port_occupancy').countDocuments(), 0)
  assert.equal(await db.collection('fixture_constraints').countDocuments(), 0)
  acceptConstraint = true
  const race = await Promise.allSettled([
    docks.latch(context('first'), request),
    docks.latch(context('second', 'account-c'), { source: other, target }),
  ])
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1)
  assert.match(race.find(result => result.status === 'rejected').reason.message, /port already occupied/)
  const first = race[0].status === 'fulfilled'
  const link = race[first ? 0 : 1].value
  const replacement = new MongoClient(uri)
  t.after(() => replacement.close())
  const restarted = service(replacement.db(name))
  assert.deepEqual(await restarted.latch(first ? context('first') : context('second', 'account-c'),
    first ? request : { source: other, target }), link)
  assert.equal(await db.collection('docking_port_occupancy').countDocuments(), 2)
  await assert.rejects(restarted.undock(context('release'), link._id), /No verified docking release/)
  assert.equal(await db.collection('docking_links').countDocuments(), 1)
  safeRelease = true
  injectImpulse = true
  await assert.rejects(restarted.undock(context('release'), link._id), /changes inertial state/)
  assert.equal(await db.collection('fixture_constraints').countDocuments(), 1)
  assert.equal(await db.collection('docking_port_occupancy').countDocuments(), 2)
  injectImpulse = false
  assert.deepEqual(await restarted.undock(context('release'), link._id), { dockId: link._id })
  assert.deepEqual(await restarted.undock(context('release'), link._id), { dockId: link._id })
  assert.equal(await db.collection('docking_port_occupancy').countDocuments(), 0)
  assert.equal(await db.collection('fixture_constraints').countDocuments(), 0)
  assert.equal(await db.collection('docking_links').countDocuments(), 0)
})
