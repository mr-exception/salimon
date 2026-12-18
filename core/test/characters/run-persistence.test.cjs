const { test } = require('node:test')
const assert = require('node:assert/strict')
const { MongoClient } = require('mongodb')
const { CharacterCustody } = require('../../dist/ship/character-custody.js')
const { RunPersistence } = require('../../dist/characters/run-persistence.js')
const { fixture, frame, command } = require('./fixture.cjs')

async function create(records, suffix) {
  const shipId = 'ship-' + suffix
  const run = await records.createRun({ id: 'run-' + suffix, ownedShipId: shipId,
    frame: frame('planet-fixed', 'landing'), inventory: { items: ['gear'] } })
  const pod = await records.createPod('pod-' + suffix, shipId, frame('ship-local', shipId))
  return { runId: run._id, podId: pod._id, binding: await records.bind(run, pod) }
}

test('repository indexes isolate accounts and pods, preserving historical ownership and custody', async t => {
  const { db, runs, uri, name, authority } = await fixture(t)
  const request = command('create')
  const [first, retry] = await Promise.all([
    runs.execute(request, records => create(records, 'original')),
    runs.execute(request, records => create(records, 'duplicate')),
  ])
  assert.deepEqual(first, retry)
  const { runId, podId, binding } = first
  const [run] = await runs.history(request.accountId)
  assert.equal(run.frame.kind, 'planet-fixed')
  const custody = new CharacterCustody(db, inventory => assert.ok(Array.isArray(inventory.items)))
  const carried = { characterId: runId, actorId: run.actorId, shipId: run.ownedShipId, regionId: request.regionId }
  await db.client.withSession(session => session.withTransaction(async () => {
    const current = await custody.read(carried, session)
    await custody.replace(carried, current.revision, { items: ['replacement'] }, session)
  }))
  const duplicate = { ...run, _id: 'forged' }
  await assert.rejects(db.collection('characters').insertOne(duplicate), { code: 11000 })
  await assert.rejects(db.collection('spawn_bindings').insertOne({ ...binding, _id: 'forged', runId: 'another' }), { code: 11000 })
  await assert.rejects(db.collection('spawn_bindings').insertOne({ ...binding, _id: 'second', podId: 'another' }), { code: 11000 })
  await assert.rejects(runs.execute(command('create', 'account-a', { kind: 'changed' }), () => assert.fail()), /conflicts/)
  await assert.rejects(runs.execute({ ...request, actorId: 'actor-b' }, () => assert.fail()), /not authorized/)
  await assert.rejects(runs.execute({ ...request, tick: { fence: 2, tick: '2' } }, () => assert.fail()), /not authorized/)
  await assert.rejects(runs.execute(command('other'), records => create(records, 'other')), /living run/)
  const terminalRequest = command('terminal')
  const terminal = await runs.execute(terminalRequest, async records => {
    const current = await records.run(runId)
    assert.deepEqual(current.carried.inventory, { items: ['replacement'] })
    const applied = await records.terminate(current, await records.bindingForRun(runId), await records.pod(podId),
      'destroyed', { items: [] }, 'loot')
    return applied.outcome
  })
  const fresh = new MongoClient(uri)
  t.after(() => fresh.close())
  const restartedDb = fresh.db(name)
  const restarted = new RunPersistence(restartedDb, authority(restartedDb), () => {})
  assert.deepEqual(await restarted.execute(terminalRequest, () => assert.fail('already committed')), terminal)
  await assert.rejects(restarted.execute(command('stale'), async records =>
    records.bind(run, await records.pod(podId))), /revision changed/)
  await assert.rejects(db.client.withSession(session => session.withTransaction(() => custody.read(carried, session))), /missing/)
  await restarted.execute(command('fresh'), records => create(records, 'fresh'))
  assert.deepEqual((await restarted.history(request.accountId)).map(row => row.status).sort(), ['alive', 'dead'])
  assert.equal((await restarted.historicalShip(runId))._id, run.ownedShipId)
  assert.equal(await db.collection('character_terminal_outcomes').countDocuments(), 1)
})

test('failed and stale lifecycle changes leave no partial writes or receipts', async t => {
  const { db, runs } = await fixture(t)
  const request = command('rollback')
  await assert.rejects(runs.execute(request, async records => {
    await create(records, 'failed')
    throw Error('fault before commit')
  }), /fault before commit/)
  for (const name of ['characters', 'character_ship_ownership', 'stasis_pods', 'spawn_bindings', 'character_operation_receipts']) {
    assert.equal(await db.collection(name).countDocuments(), 0)
  }
  await assert.rejects(runs.execute(request, records => records.createRun({
    id: 'run', ownedShipId: 'ship', frame: frame('planet-fixed', 'unknown'), inventory: { items: [] },
  })), /Unverified lifecycle frame/)
  const results = await Promise.allSettled([
    runs.execute(request, records => create(records, 'a')),
    runs.execute(command('rival'), records => create(records, 'b')),
  ])
  assert.deepEqual(results.map(item => item.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(await db.collection('characters').countDocuments(), 1)
  assert.equal(await db.collection('character_operation_receipts').countDocuments(), 1)
})
