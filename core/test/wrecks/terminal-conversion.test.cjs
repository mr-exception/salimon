const assert = require('node:assert/strict')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { openTerminalWrecks } = require('../../dist/wrecks/terminal-conversion.js')
const { openLootRecovery } = require('../../dist/loot/physical-recovery.js')
const { openPresence } = require('../../dist/characters/presence.js')
const { compileLootRetention } = require('../../dist/loot/valuation.js')
const { freshGearBench, startGearJob } = require('../../dist/crafting/gear-bench.js')
const { freshFabricator } = require('../../dist/crafting/scoutFabricator.js')
const { startingResourceInventory } = require('../../dist/crafting/resourceInventory.js')
const { shipKey } = require('../../dist/ship/ship-custody.js')
const { frame, fixture, command } = require('../characters/fixture.cjs')
const { setup, fixturePorts } = require('../characters/pod-binding-fixture.cjs')

const shipId = 'ship-a'
const eventId = 'fatal-contact'
const key = shipKey('outpost', shipId)
const request = { shipId, eventId, shipRevision: 4 }
const motion = { ...frame('open-space', 'orbit'), velocity: [15, 2, 1], angularVelocity: [0, 0.2, 0],
  orientation: [0, 0, 0, 1], gravityModelId: 'published-orbit-gravity' }

function retention() {
  const ordinary = { base: 1, rarity: 'basic', upgradeRank: 0, specialWeight: 1 }
  const parts = ['hull', 'locker', 'tray', 'support']
  return compileLootRetention({ version: 'wreck-test', items: Object.fromEntries(
    [...parts, 'mineral', 'biomass', 'suit:basic', 'module:temperature:t1'].map(id => [id, ordinary])),
  rarityWeights: { basic: 1 }, upgradeWeight: 120, conditionFloorPermille: 500,
  grades: [{ id: 'public', minimumScore: '0', lifetimeTicks: 600, allowExpiry: true }],
  pressure: { records: 5, grams: 10000 } }, parts)
}

async function scenario(t) {
  const env = await setup(t, fixture)
  const { db, seed } = env
  await seed('a', 'offline', true)
  await seed('b', 'online')
  await seed('c', 'offline')
  await db.collection('stasis_pods').updateOne({ _id: 'pod-b' },
    { $set: { shipId, frame: frame('ship-local', shipId) } })
  await db.collection('characters').updateOne({ _id: 'run-c' }, { $set: { frame: frame('ship-local', shipId) } })
  const stores = Object.fromEntries([['retained', { mineral: 2 }], ['released', { biomass: 3 }], ['lost', { mineral: 1 }]]
    .map(([id, items]) => [id, { ...startingResourceInventory(), id, shipId, items }]))
  await db.collection('ship_custody').insertOne({ _id: key, regionId: 'outpost', shipId, revision: 4, watermark: 9,
    containers: [], craftingGrants: [], state: { shipId, stores, fabricator: freshFabricator() } })
  await db.collection('ship_operation_sequences').insertOne({ _id: 'outpost', sequence: 9 })
  await db.collection('character_loot_outcomes').insertOne({ _id: 'previous-drop', version: 1, runId: 'former-run',
    reason: 'unsafe-logout', operationId: 'old-departure', proofId: 'old-anchor', tick: { fence: 1, tick: '1' },
    frame: frame('ship-local', shipId), items: { mineral: 1 }, equipment: [], grams: 1000 })
  const parts = [['hull', 10000], ['locker', 2000], ['tray', 3000], ['support', 4000]].map(([id, mineral]) =>
    ({ id, definitionId: id, kind: id === 'hull' ? 'structure' : 'module', materials: { mineral },
      conditionPermille: 1000, upgradeRank: id === 'locker' ? 2 : 0 }))
  const manifest = { kind: 'terminal-ship-damage', eventId, shipRevision: 4, sourceHistoryRef: 'ship-history-a',
    pose: motion, parts, outcomes: [
      { id: 'hull', status: 'intact', conditionPermille: 1000 },
      { id: 'locker', status: 'damaged', conditionPermille: 500 },
      { id: 'tray', status: 'destroyed-salvageable', conditionPermille: 0 },
      { id: 'support', status: 'lost', conditionPermille: 0 },
    ], storage: [
      { id: 'retained', partId: 'locker', fate: 'retained', anchor: { frame: frame('ship-local', shipId), proofId: 'locker' } },
      { id: 'released', partId: 'tray', fate: 'released', anchor: { frame: motion, proofId: 'physical-release' } },
      { id: 'lost', partId: 'support', fate: 'lost' },
    ] }
  function service(database = db, verified = manifest) {
    return openTerminalWrecks(database, { ...fixturePorts(database), pods: fixturePorts(database),
      async resolveDamage(_ship, _eventId, tick) { return verified && { ...verified, tick } },
      async mayInspect(context) { return context.actorId === 'actor-b' },
    }, retention())
  }
  return { ...env, manifest, service }
}

test('terminal conversion preserves real motion, custody, original ownership and actual assigned-pod results', async t => {
  const { db, context, service, uri, name, runs } = await scenario(t)
  const wrecks = service()
  const receipts = await Promise.all(['one', 'two'].map(id => wrecks.convert(context(id), request)))
  assert.deepEqual(receipts[0], receipts[1])
  const result = receipts[0]
  assert.deepEqual(result.materialGrams, { opening: 23500, retained: 17000, released: 1500, lost: 5000 })
  assert.deepEqual(result.podOutcomes, [{ podId: 'pod-a', terminalRunId: 'run-a' }, { podId: 'pod-b', terminalRunId: null }])
  await assert.rejects(wrecks.inspect(context('remote'), result.wreckId), /inaccessible/)
  const before = await wrecks.inspect(context('inspect', 'b'), result.wreckId)
  assert.deepEqual(before.pose, motion)
  assert.equal(before.navigation, 'permanently-disabled')
  assert.deepEqual(before.parts.map(part => [part.id, part.status]),
    [['hull', 'intact'], ['locker', 'damaged'], ['tray', 'destroyed-salvageable']])
  assert.equal(before.inventory.length, 2)
  assert.equal(before.valuation.expiresAtTick, '602')
  const cache = await db.collection('character_loot_outcomes').findOne({ _id: 'previous-drop' })
  assert.equal(cache.frame.supportId, result.wreckId)
  assert.equal(cache.frame.kind, 'wreck-local')
  assert.equal(cache.departureFrame.supportId, shipId)
  assert.equal(cache.recovery.revision, 1)
  const released = await db.collection('character_loot_outcomes').findOne({ wreckId: result.wreckId, sourceStoreId: 'released' })
  assert.equal(released.frame.kind, 'open-space')
  assert.equal(released.items.biomass, 3)
  assert.equal(await db.collection('ship_custody').findOne({ _id: key }), null)
  const owner = await db.collection('character_ship_ownership').findOne({ _id: shipId })
  assert.equal(owner.runId, 'run-a')
  assert.equal((await db.collection('characters').findOne({ _id: 'run-a' })).status, 'dead')
  assert.equal((await db.collection('characters').findOne({ _id: 'run-b' })).status, 'alive')
  assert.equal(await db.collection('spawn_bindings').countDocuments({ runId: 'run-b', active: true }), 0)
  assert.equal((await db.collection('characters').findOne({ _id: 'run-c' })).status, 'alive')
  assert.equal(await db.collection('spawn_bindings').countDocuments({ runId: 'run-c', active: true }), 1)
  const terminal = await db.collection('ship_terminal_outcomes').findOne({ _id: shipId })
  assert.equal(terminal.sequence, 10)
  assert.deepEqual(terminal.lostStorage.lost.items, { mineral: 1 })
  assert.equal(terminal.partOutcomes.find(part => part.id === 'support').status, 'lost')

  const expiresAt = new Date(Date.now() + 60000)
  await db.collection('accounts').insertOne({ _id: 'account-b', status: 'active', verificationDeadline: expiresAt })
  await db.collection('sessions').insertOne({ _id: 'b-live', accountId: 'account-b', expiresAt })
  await runs.execute({ ...context('set-present', 'b'), intent: { kind: 'position-fixture' } }, async records => {
    const run = await records.setFrame(await records.run('run-b'), frame('wreck-local', result.wreckId))
    await openPresence(db).change(run, null, { state: 'online', sessionId: 'b-live' }, records.session)
    return { positioned: true }
  })
  const account = await db.collection('characters').findOne({ _id: 'run-b' })
  const recovery = openLootRecovery(db, { ...fixturePorts(db), retention: retention(),
    async resolveReach(run, loot, ctx) {
      return run.frame.supportId === loot.frame.supportId ? { frame: loot.frame, tick: ctx.tick } : null
    },
  })
  await recovery.take({ ...context('take-aboard', 'b'), sessionId: 'b-live' }, {
    lootId: 'previous-drop', lootRevision: 1, runId: 'run-b', presenceRevision: 0,
    carriedRevision: account.carried.revision, item: { definitionId: 'mineral', count: 1 },
  })
  const after = await wrecks.inspect(context('after', 'b'), result.wreckId)
  assert.equal(after.inventory.length, 1)
  assert.equal(BigInt(after.valuation.score), BigInt(before.valuation.score) - 1n)
  assert.equal(after.valuation.expiresAtTick, before.valuation.expiresAtTick)

  const replacement = new MongoClient(uri)
  t.after(() => replacement.close())
  const restarted = service(replacement.db(name), null)
  assert.deepEqual(await restarted.convert(context('one'), request), result)
  assert.deepEqual(await restarted.convert(context('same-damage-event'), request), result)
  assert.equal((await restarted.terminalOutcome(shipId)).wreckId, result.wreckId)
  await assert.rejects(restarted.convert(context('stale-restore'), { ...request, eventId: 'conflicting' }), /already terminal/)
})

test('a wreck keeps the suit under repair and loses only the repair material with its bench', async t => {
  const { db, context, service, manifest } = await scenario(t)
  const gear = [{ id: 'gear:0:worn', definitionId: 'suit:basic', remaining: '400/1', location: { kind: 'inventory' } },
    { id: 'gear:0:module', definitionId: 'module:temperature:t1', remaining: '900/1', location: { kind: 'installed', suitId: 'gear:0:worn', slot: 0 } }]
  const bench = startGearJob(freshGearBench(), 'repair', 1000, { amount: '600/1', gear })
  await db.collection('ship_custody').updateOne({ _id: key }, { $set: { 'state.bench': bench } })
  const stored = { id: 'gear:0:stored', definitionId: 'module:poison:t1', remaining: '1000/1', location: { kind: 'inventory' } }
  await db.collection('ship_custody').updateOne({ _id: key }, { $set: { 'state.stores.retained.equipment': { version: 1, generation: 0, instances: [stored] } } })
  const storage = [...manifest.storage, { id: 'wreck-gear-bench', partId: 'locker', fate: 'retained',
    anchor: { frame: frame('ship-local', shipId), proofId: 'bench' } }]
  await assert.rejects(service(db, manifest).convert(context('incomplete'), request), /Incomplete storage/)
  await assert.rejects(service(db, { ...manifest, storage }).convert(context('unsupported'), request), /Missing terminal process support/)
  const { wreckId, materialGrams } = await service(db, { ...manifest, storage, benchModuleId: 'support' }).convert(context('wreck'), request)
  assert.deepEqual(materialGrams, { opening: 28500, retained: 21000, released: 1500, lost: 6000 })
  const kept = await db.collection('character_loot_outcomes').findOne({ wreckId, sourceStoreId: 'wreck-gear-bench' })
  assert.deepEqual(kept.equipment, gear)
  const locker = await db.collection('character_loot_outcomes').findOne({ wreckId, sourceStoreId: 'retained' })
  assert.deepEqual([locker.items, locker.equipment], [{ mineral: 2 }, [stored]])
})

test('non-terminal ships, unknown damage and mislabeled custody fail closed', async t => {
  const { db, context, manifest, service } = await scenario(t)
  await assert.rejects(service(db, null).convert(context('abandoned-intact'), request), /terminal ship damage unavailable/)
  const duplicate = { ...manifest, outcomes: [manifest.outcomes[0], ...manifest.outcomes.slice(0, -1)] }
  await assert.rejects(service(db, duplicate).convert(context('malformed'), request), /duplicate damage/)
  const falseRelease = structuredClone(manifest)
  falseRelease.storage[0].fate = 'released'
  await assert.rejects(service(db, falseRelease).convert(context('false-release'), request), /contradicts/)
  assert.equal(await db.collection('wreck_custody').countDocuments(), 0)
  assert.equal((await db.collection('ship_custody').findOne({ _id: key })).revision, 4)
})

test('a late transaction failure rolls back wreck, loot, pods and ship together before total loss commits', async t => {
  const { db, context, manifest, service } = await scenario(t)
  const total = { ...manifest, outcomes: manifest.outcomes.map(({ id }) => ({ id, status: 'lost', conditionPermille: 0 })),
    storage: manifest.storage.map(({ id, partId }) => ({ id, partId, fate: 'lost' })) }
  const wrecks = service(db, total)
  await db.command({ collMod: 'ship_terminal_outcomes', validator: { rejected: true } })
  await assert.rejects(wrecks.convert(context('retry'), request), { code: 121 })
  assert.equal(await db.collection('wreck_custody').countDocuments(), 0)
  assert.equal(await db.collection('character_terminal_outcomes').countDocuments(), 0)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 1)
  assert.equal(await db.collection('stasis_pods').countDocuments({ shipId, status: 'functional' }), 2)
  assert.equal((await db.collection('ship_operation_sequences').findOne({ _id: 'outpost' })).sequence, 9)
  assert.ok(await db.collection('ship_custody').findOne({ _id: key }))
  await db.command({ collMod: 'ship_terminal_outcomes', validator: {} })
  const done = await wrecks.convert(context('retry'), request)
  assert.deepEqual(done.materialGrams, { opening: 23500, retained: 0, released: 0, lost: 23500 })
  assert.deepEqual((await wrecks.inspect(context('view', 'b'), done.wreckId)).parts, [])
})
