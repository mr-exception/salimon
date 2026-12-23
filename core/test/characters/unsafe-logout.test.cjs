const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openUnsafeLogout } = require('../../dist/characters/unsafe-logout.js')
const { frame } = require('./fixture.cjs')
const { context, ports, setup } = require('./safe-logout-fixture.cjs')

function actions(db, getAnchor) {
  const resolved = {
    ...ports(db),
    async departure(run, presence, tick, session) {
      return getAnchor(run, tick, session)
    },
  }
  return openUnsafeLogout(db, resolved)
}

const anchor = (frame, tick) => ({ frame, tick, proofId: 'live-departure' })
const request = { runId: 'run-a', presenceRevision: 0, carriedRevision: 0 }

test('intentional exit deposits exact carried items at independently owned ship-local anchor', async t => {
  const { db, safe, runId } = await setup(t)
  await safe.admit(context('initial'), runId, null)
  const departure = frame('ship-local', 'visiting-ship')
  const factory = () => actions(db, (_run, tick) => anchor(departure, tick))
  const records = db.collection('characters')
  const before = await records.findOne({ _id: runId })
  const exit = await factory()(context('logout'), request)
  const cache = await db.collection('character_loot_outcomes').findOne({ _id: exit.lootId })
  assert.equal(exit.kind, 'offline')
  assert.equal(exit.controls, 'clear')
  assert.deepEqual(cache.frame, departure)
  assert.deepEqual(cache.items, before.carried.inventory.items)
  assert.deepEqual(cache.equipment, before.carried.inventory.equipment.instances)
  assert.equal(cache.reason, 'unsafe-logout')
  assert.equal(cache.operationId, 'logout')
  assert.deepEqual(cache.tick, context('logout').tick)
  const after = await records.findOne({ _id: runId })
  assert.deepEqual(after.carried.inventory.items, {})
  assert.deepEqual(after.carried.inventory.equipment.instances, [])
  assert.equal(after.ownedShipId, before.ownedShipId)
  assert.deepEqual(await factory()(context('logout'), request), exit)
  await assert.rejects(factory()(context('logout'), { ...request, carriedRevision: 1 }), /conflicts/)
  await assert.rejects(factory()(context('older-checkpoint'), request), /custody changed/)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 1)
  const admission = await safe.admit(context('return', 'replacement-session'), runId, exit.presenceRevision)
  assert.equal(admission.frame.supportId, before.ownedShipId)
  assert.equal(admission.controls, 'clear')
})

test('living run without functional binding deposits every carried item on terminal commit', async t => {
  const { db, runId, podId, safe, pods } = await setup(t)
  await safe.admit(context('initial'), runId, null)
  const pod = await db.collection('stasis_pods').findOne({ _id: podId })
  await pods.commit(context('destroy'), { podId, kind: 'destroyed', expectedPodRevision: pod.revision })
  const departure = frame('planet-fixed', 'landing')
  const logout = actions(db, (_run, tick) => anchor(departure, tick))
  const before = await db.collection('characters').findOne({ _id: runId })
  const result = await logout(context('terminal-logout'), request)
  assert.equal(result.kind, 'terminal')
  assert.equal(result.outcome.cause, 'unsafe-logout')
  const row = await db.collection('characters').findOne({ _id: runId })
  assert.deepEqual(row.carried.inventory.items, {})
  assert.deepEqual(row.carried.inventory.equipment.instances, [])
  assert.equal(row.status, 'dead')
  assert.deepEqual(await db.collection('character_ship_ownership').findOne({ runId }),
    { _id: row.ownedShipId, runId, version: 1 })
  const loot = await db.collection('character_loot_outcomes').findOne({ _id: result.lootId })
  assert.equal(loot.frame.kind, 'planet-fixed')
  assert.deepEqual(loot.items, { mineral: 2 })
  assert.deepEqual(loot.equipment, before.carried.inventory.equipment.instances)
  assert.equal((await safe.admit(context('return'), runId, result.presenceRevision)).kind, 'terminal')
})

test('anchor or subsequent write failure rolls back debit, loot, presence and receipt', async t => {
  const { db, safe, runId } = await setup(t)
  await safe.admit(context('initial'), runId, null)
  await assert.rejects(actions(db, () => null)(context('unknown'), request), /anchor unavailable/)
  await assert.rejects(actions(db, run => anchor(run.frame, { tick: '1', fence: 1 }))(context('stale-tick'), request),
    /anchor unavailable/)
  const logout = actions(db, (run, tick) => anchor(run.frame, tick))
  await db.command({ collMod: 'presence_records', validator: { state: 'online' } })
  await assert.rejects(logout(context('retry'), request), { code: 121 })
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 0)
  assert.equal(await db.collection('character_operation_receipts').countDocuments({ 'command.operationId': 'retry' }), 0)
  assert.deepEqual((await db.collection('characters').findOne({ _id: runId })).carried.inventory.items, { mineral: 2 })
  await db.command({ collMod: 'presence_records', validator: {} })
  assert.equal((await logout(context('retry'), request)).kind, 'offline')
})
