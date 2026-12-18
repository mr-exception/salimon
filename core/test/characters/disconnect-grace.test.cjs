const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openDisconnectGrace } = require('../../dist/characters/disconnect-grace.js')
const { frame } = require('./fixture.cjs')
const { context, ports, setup } = require('./safe-logout-fixture.cjs')
const { catalog } = require('./pod-binding-fixture.cjs')

const source = { runId: 'run-a', presenceRevision: 0 }
const inGrace = { ...source, presenceRevision: 1 }
const at = (id, tick, session) => context(id, session, String(tick))

function runtime(db) {
  const avatar = frame('ship-local', 'visiting-ship')
  const state = { healthy: true, network: true, age: 5_000, clockId: 'continuous' }
  const owner = {
    ...ports(db),
    async liveClock(tick) {
      return state.healthy ? { clockId: state.clockId, tick, verifiedCheckpointAgeMs: state.age } : null
    },
    async networkLoss() { return state.network },
    async avatarFrame() { return avatar },
    async departure(_run, _row, tick) { return { frame: avatar, tick, proofId: 'last-avatar-tick' } },
  }
  return { avatar, state, newService: () => openDisconnectGrace(db, owner, 60, catalog) }
}

test('loss creates one 60-second window, preserves avatar, and reconnects before deadline at current pose', async t => {
  const { db, runId, safe } = await setup(t)
  await safe.admit(context('initial'), runId, null)
  const { avatar, newService } = runtime(db)
  const service = newService()
  const started = await service.disconnect(at('loss', 2), source)
  assert.deepEqual(started, { kind: 'grace', runId, presenceRevision: 1,
    expiresAtTick: '3602', avatar: 'retain', controls: 'clear' })
  assert.deepEqual(await service.disconnect(at('duplicate-callback', 20), source), started)
  await assert.rejects(service.expire(at('early', 3601), inGrace), /still active/)
  await assert.rejects(safe.admit(at('different-entry', 100, 'replacement-session'), runId, 1), /Conflicting/)
  const resumed = await service.reconnect(at('return', 3601, 'replacement-session'), inGrace)
  assert.deepEqual(resumed.frame, avatar)
  assert.equal(resumed.controls, 'clear')
  await assert.rejects(newService().expire(at('late', 3602), inGrace), /presence changed/)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 0)
  assert.equal((await db.collection('presence_records').findOne({ _id: runId })).sessionId, 'replacement-session')
})

test('verified deadline settles once after online pod destruction, including restart and old session revocation', async t => {
  const { db, runId, podId, safe, pods } = await setup(t)
  await safe.admit(context('initial'), runId, null)
  const { newService } = runtime(db)
  await newService().disconnect(at('loss', 2), source)
  const pod = await db.collection('stasis_pods').findOne({ _id: podId })
  await pods.commit(at('destroy', 3), { kind: 'destroyed', podId, expectedPodRevision: pod.revision })
  assert.equal((await db.collection('characters').findOne({ _id: runId })).status, 'alive')
  await db.collection('sessions').updateOne({ _id: 'active-session' }, { $set: { revokedAt: new Date() } })
  await assert.rejects(newService().reconnect(at('deadline', 3602, 'replacement-session'), inGrace), /grace expired/)
  const result = await newService().expire(at('expiry', 3602), inGrace)
  assert.equal(result.kind, 'terminal')
  assert.equal(result.outcome.cause, 'unsafe-logout')
  assert.deepEqual(await newService().expire(at('expiry', 3603), inGrace), result)
  assert.deepEqual((await newService().reconnect(at('after-death', 3603, 'replacement-session'), inGrace)).outcome,
    result.outcome)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 1)
})

test('recovered pod permits expiry to offline custody, while stale checkpoints and outage cannot advance grace', async t => {
  const { db, runId, podId, flags, safe, pods } = await setup(t)
  await safe.admit(context('initial'), runId, null)
  const { state, newService } = runtime(db)
  const grace = newService()
  state.network = false
  await assert.rejects(grace.disconnect(at('maintenance', 2), source), /network loss unverified/)
  state.network = true
  await grace.disconnect(at('network-loss', 2), source)
  const revision = async () => (await db.collection('stasis_pods').findOne({ _id: podId })).revision
  await pods.commit(at('power-loss', 3), { kind: 'power', podId, expectedPodRevision: await revision() })
  assert.equal((await db.collection('stasis_pods').findOne({ _id: podId })).status, 'disabled')
  assert.equal(await db.collection('spawn_bindings').countDocuments({ runId, active: true }), 1)
  await flags({ freeQ: 6 })
  await pods.commit(at('power-recovered', 4), { kind: 'power', podId, expectedPodRevision: await revision() })
  state.healthy = false
  await assert.rejects(newService().expire(at('during-outage', 9999), inGrace), /checkpoint unavailable/)
  state.healthy = true
  state.age = 30_000
  await assert.rejects(newService().expire(at('stale-checkpoint', 3602), inGrace), /checkpoint unavailable/)
  state.age = 0
  state.clockId = 'unrelated-clock'
  await assert.rejects(newService().expire(at('new-epoch', 3602), inGrace), /continuity unverified/)
  state.clockId = 'continuous'
  await assert.rejects(newService().expire(at('old-snapshot', 1), inGrace), /continuity unverified/)
  const stale = at('stale-owner', 3602)
  stale.tick.fence = 2
  await assert.rejects(newService().expire(stale, inGrace), /not authorized/)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 0)
  const [a, b] = await Promise.all([grace.expire(at('resume-expiry', 3602), inGrace),
    newService().expire(at('resume-expiry', 3602), inGrace)])
  assert.equal(a.kind, 'offline')
  assert.deepEqual(a, b)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 1)
  assert.equal((await db.collection('presence_records').findOne({ _id: runId })).grace, undefined)
})

test('previously committed avatar death survives later expiry and reconnect without a second outcome', async t => {
  const { db, runId, runs, safe } = await setup(t)
  const { command } = require('./fixture.cjs')
  const { openPresence } = require('../../dist/characters/presence.js')
  const { stageLoot } = require('../../dist/characters/loot-custody.js')
  await safe.admit(context('initial'), runId, null)
  const { newService } = runtime(db)
  const grace = newService()
  await grace.disconnect(at('loss', 2), source)
  const death = await runs.execute({ ...command('hazard', 'account-a'), tick: { fence: 1, tick: '15' } }, async records => {
    const run = await records.run(runId)
    await openPresence(db).lock(run, records.session)
    const binding = await records.bindingForRun(runId)
    const pod = await records.pod(binding.podId)
    const { inventory, lootId } = await stageLoot(records, run, { reason: 'death', cause: 'hazard' },
      async () => ({ frame: run.frame, proofId: 'verified-hazard-anchor' }), catalog)
    const released = await records.release(run, binding, pod)
    return records.commitTerminal(released.run, 'hazard', inventory, lootId)
  })
  const results = await Promise.all([
    grace.expire(at('expiry', 3602), inGrace),
    newService().reconnect(at('return', 3602, 'replacement-session'), inGrace),
  ])
  for (const result of results) assert.deepEqual(result.outcome, death)
  assert.equal(await db.collection('character_terminal_outcomes').countDocuments(), 1)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 1)
})
