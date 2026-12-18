const assert = require('node:assert/strict')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { frame } = require('../characters/fixture.cjs')
const { openSpace, recovery, makeLoot } = require('./fixture.cjs')

for (const anchor of [frame('planet-fixed', 'landing'), frame('ship-local', 'visiting-ship'), openSpace]) {
  test('public loot follows ' + anchor.kind + ' support and inspection leaves custody untouched', async t => {
    const { db, lootId, recipient } = await makeLoot(t, anchor)
    const position = anchor.kind === 'open-space' ? [61, 1.5, 3] : anchor.position
    const first = await recipient('b', { ...anchor, position })
    const second = await recipient('c', { ...anchor, position })
    const remote = await recipient('d', { ...anchor, position: [500, 500, 500] })
    const service = recovery(db)
    const records = db.collection('character_loot_outcomes')
    const before = await records.findOne({ _id: lootId })
    const receipts = await db.collection('character_operation_receipts').countDocuments()
    const views = await Promise.all([first, second].map(player => service.inspect(player.ctx('inspect'), player.query)))
    assert.deepEqual(views[0], views[1])
    assert.equal(views[0].grams, 5500)
    assert.deepEqual(views[0].frame.position, position)
    assert.deepEqual(views[0].equipment, before.equipment)
    assert.equal(views[0].revision, 0)
    await assert.rejects(service.take(remote.ctx('remote'), { ...remote.request, item: { definitionId: 'mineral', count: 1 } }), /physical access/)
    assert.deepEqual(await records.findOne({ _id: lootId }), before)
    assert.equal(await records.countDocuments(), 1)
    assert.equal(await db.collection('character_operation_receipts').countDocuments(), receipts)
  })
}

test('concurrent withdrawals serialize, exact equipment graph survives and retirement survives restart', async t => {
  const { db, lootId, recipient, uri, name } = await makeLoot(t)
  const first = await recipient('b', frame('planet-fixed', 'landing'))
  const second = await recipient('c', frame('planet-fixed', 'landing'))
  const service = recovery(db)
  const item = { definitionId: 'mineral', count: 1 }
  const both = [first, second]
  const results = await Promise.allSettled(both.map(player => service.take(player.ctx('race'), { ...player.request, item })))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const failed = results.findIndex(result => result.status === 'rejected')
  assert.match(results[failed].reason.message, /Loot revision changed/)
  const player = both[failed]
  await service.take(player.ctx('remaining-stock'), { ...player.request, lootRevision: 1, item })

  const { equipment, grams } = await service.inspect(player.ctx('inspect'), player.query)
  assert.equal(grams, 3500)
  const suit = equipment.find(gear => gear.location.kind === 'equipped')
  const module = equipment.find(gear => gear.location.kind === 'installed')
  const finalRequest = { ...player.request, lootRevision: 2, carriedRevision: 1, item: { instanceId: suit.id } }
  await assert.rejects(service.take(player.ctx('module-only'), { ...finalRequest, item: { instanceId: module.id } }), /with its suit/)
  const reply = await service.take(player.ctx('final'), finalRequest)
  assert.equal(reply.retired, true)
  assert.equal(reply.movedGrams, 3500)

  const replacement = new MongoClient(uri)
  t.after(() => replacement.close())
  const restarted = recovery(replacement.db(name))
  assert.deepEqual(await restarted.take(player.ctx('final'), finalRequest), reply)
  await assert.rejects(restarted.take(player.ctx('stale-cache'), { ...finalRequest, carriedRevision: 2 }), /unavailable/)
  await assert.rejects(restarted.inspect(player.ctx('inspect'), player.query), /unavailable/)
  const row = await db.collection('character_loot_outcomes').findOne({ _id: lootId })
  assert.equal(row.recovery.status, 'empty')
  assert.equal(row.recovery.remaining.grams, 0)
  const recipientRow = await db.collection('characters').findOne({ _id: player.query.runId })
  assert.deepEqual(recipientRow.carried.inventory.equipment.instances,
    [{ ...suit, location: { kind: 'inventory' } }, module])
})

test('capacity, malformed picks, stale owner and failed writes cannot debit public loot', async t => {
  const { db, lootId, recipient } = await makeLoot(t)
  const full = await recipient('b', frame('planet-fixed', 'landing'), { items: { mineral: 10 } })
  const player = await recipient('c', frame('planet-fixed', 'landing'))
  const service = recovery(db)
  const item = { definitionId: 'mineral', count: 1 }
  await assert.rejects(service.take(full.ctx('full'), { ...full.request, item }), /capacity/)
  assert.throws(() => service.take(player.ctx('bad-count'), { ...player.request, item: { ...item, count: 0.1 } }), /selection/)
  assert.throws(() => service.take(player.ctx('extraneous'), { ...player.request, item: { ...item, mass: 0 } }), /selection/)
  const stale = player.ctx('stale-owner')
  stale.tick.fence = 2
  await assert.rejects(service.take(stale, { ...player.request, item }), /not authorized/)
  const accounts = db.collection('characters')
  const before = await accounts.findOne({ _id: player.request.runId })
  await db.command({ collMod: 'characters', validator: { 'carried.revision': 0 } })
  await assert.rejects(service.take(player.ctx('rollback'), { ...player.request, item }), { code: 121 })
  assert.deepEqual(await accounts.findOne({ _id: player.request.runId }), before)
  assert.equal((await db.collection('character_loot_outcomes').findOne({ _id: lootId })).recovery, undefined)
  assert.equal(await db.collection('character_operation_receipts').countDocuments({ 'command.operationId': 'rollback' }), 0)
  await db.command({ collMod: 'characters', validator: {} })
  assert.equal((await service.take(player.ctx('rollback'), { ...player.request, item })).movedGrams, 1000)
})

test('two final-count claims produce one credit and one empty retirement', async t => {
  const { db, lootId, recipient } = await makeLoot(t)
  const first = await recipient('b', frame('planet-fixed', 'landing'))
  const second = await recipient('c', frame('planet-fixed', 'landing'))
  const service = recovery(db)
  const { equipment } = await service.inspect(first.ctx('inspect'), first.query)
  const suitId = equipment.find(gear => gear.location.kind === 'equipped').id
  await service.take(first.ctx('gear'), { ...first.request, item: { instanceId: suitId } })
  const results = await Promise.allSettled([first, second].map((player, index) => service.take(player.ctx('last-stock'),
    { ...player.request, lootRevision: 1, carriedRevision: 1 - index, item: { definitionId: 'mineral', count: 2 } })))
  assert.equal(results.filter(result => result.status === 'fulfilled' && result.value.retired).length, 1)
  assert.equal(results.filter(result => result.status === 'rejected' && /unavailable/.test(result.reason.message)).length, 1)
  const row = await db.collection('character_loot_outcomes').findOne({ _id: lootId })
  assert.equal(row.recovery.revision, 2)
  assert.equal(row.recovery.status, 'empty')
  const runs = await db.collection('characters').find({ _id: { $in: ['run-b', 'run-c'] } }).toArray()
  assert.equal(runs.reduce((sum, run) => sum + (run.carried.inventory.items.mineral ?? 0), 0), 2)
})
