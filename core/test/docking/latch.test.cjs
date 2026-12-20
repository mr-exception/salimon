const assert = require('node:assert/strict')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { openDockLatch } = require('../../dist/docking/latch')
const { fixture, command } = require('../characters/fixture.cjs')

test('authorized funded contact latches both ports once and releases only with a verified constraint handoff', async t => {
  const { db, authority, uri, name } = await fixture(t)
  const context = (id, account) => { const { intent, ...rest } = command(id, account); return rest }
  const source = { bodyId: 'ship-a', portId: 'front' }
  const target = { bodyId: 'station-b', portId: 'ring' }
  const other = { bodyId: 'ship-c', portId: 'front' }
  let funded = false
  let acceptConstraint = true
  let safeRelease = false
  const service = database => openDockLatch(database, {
    ...authority(database),
    async resolveContact({ regionId, tick }, request) {
      if (!funded) return null
      const sample = { regionId, tick, frameId: 'test-inertial', positionM: [0, 0, 0], pointVelocityMps: [8, 0, 0],
        angularVelocityRadS: [0, 0, 0.2], up: [0, 1, 0], operational: true, occupied: false, interfaceId: 'fixture' }
      return { source: { ...sample, ...request.source, bodyKind: 'ship', outward: [1, 0, 0] },
        target: { ...sample, ...request.target, bodyKind: 'station', outward: [-1, 0, 0] }, passageId: 'fixture-passage',
        limits: { separationM: 0.01, relativeSpeedMps: 0.01, relativeRotationRadS: 0.01, axisErrorRad: 0.01, rollErrorRad: 0.01 } }
    },
    async installConstraint(_context, link, session) {
      await database.collection('fixture_constraints').insertOne({ _id: link._id }, { session })
      return acceptConstraint
    },
    async releaseConstraint(_context, link, session) {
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
  assert.deepEqual(await restarted.undock(context('release'), link._id), { dockId: link._id })
  assert.deepEqual(await restarted.undock(context('release'), link._id), { dockId: link._id })
  assert.equal(await db.collection('docking_port_occupancy').countDocuments(), 0)
  assert.equal(await db.collection('fixture_constraints').countDocuments(), 0)
  assert.equal(await db.collection('docking_links').countDocuments(), 0)
})
