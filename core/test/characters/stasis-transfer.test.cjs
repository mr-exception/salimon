const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const path = require('node:path')
const { once } = require('node:events')
const { test } = require('node:test')
const { openStasisTransfer } = require('../../dist/characters/stasis-transfer.js')
const { openUnsafeLogout } = require('../../dist/characters/unsafe-logout.js')
const { openDisconnectGrace } = require('../../dist/characters/disconnect-grace.js')
const { openStarterProvisioning } = require('../../dist/characters/provisioning.js')
const { CharacterCustody } = require('../../dist/ship/character-custody.js')
const { validateCarriedStock } = require('../../dist/characters/provisioning.js')
const { startPodPower } = require('../../dist/characters/pod-power.js')
const { freshEquipment } = require('../../dist/crafting/equipment.js')
const { frame } = require('./fixture.cjs')
const { catalog } = require('./pod-binding-fixture.cjs')
const { party, setupTransfer } = require('./transfer-invitation-fixture.cjs')
const { transferPorts } = require('./stasis-transfer-fixture.cjs')

async function approve(service, { sequence = '', podId = 'pod-b', hostRegion = 'outpost', revision = 0, letter = 'a',
  runId = 'run-' + letter, tick = '4000' } = {}) {
  const { invitations } = service
  const invitee = id => party(letter, id + sequence, tick)
  const host = id => ({ ...party('b', id + sequence, tick), regionId: hostRegion })
  const { code } = await invitations.generate(invitee('issue'), runId, revision)
  const created = await invitations.submit(host('submit'), 'run-b', podId, code, 0)
  assert.equal(created.kind, 'pending')
  if (created.offlineDeath) assert.equal((await invitations.confirmOfflineDeath(host('death'), created.request,
    created.offlineDeath, true)).kind, 'confirmed')
  assert.equal((await invitations.review(invitee('approve'), created.request, 'approve')).kind, 'approved')
  return created.request
}

async function setup(t, region) {
  const env = await setupTransfer(t, region)
  const { db, secret, clock } = env
  const state = { accessRevision: 0 }
  const owners = transferPorts(db, state)
  return { ...env, state, owners, fresh: () => openStasisTransfer(db, owners, secret, catalog, clock) }
}

test('cross-region transfer is atomic, suitless and conserves identity through a later permitted gift', async t => {
  const { db, fresh, state, runs } = await setup(t, 'destination-region')
  const service = fresh()
  const runColl = db.collection('characters')
  await runColl.updateOne({ _id: 'run-a' }, { $set: { health: 47, exposure: { radiation: 26 },
    progress: { landmarks: ['observatory'] } } })
  const before = await runColl.findOne({ _id: 'run-a' })
  const ownership = await db.collection('character_ship_ownership').find().sort({ _id: 1 }).toArray()
  const request = await approve(service, { hostRegion: 'destination-region' })
  const command = party('a', 'commit')
  const region = db.collection('fixture_owner')
  await region.updateOne({ _id: 'destination-region' }, { $set: { fence: 2 } })
  await assert.rejects(service.commit(command, request), /Related region owner not authorized/)
  await region.updateOne({ _id: 'destination-region' }, { $set: { fence: 1 } })
  state.blocked = true
  await assert.rejects(service.commit(command, request), /habitable destination unavailable/)
  state.blocked = false
  state.departureUnknown = true
  await assert.rejects(service.commit(command, request), /departure unavailable/)
  state.departureUnknown = false
  const result = await service.commit(command, request)
  assert.equal(result.kind, 'transferred')
  assert.equal(result.frame.regionId, 'destination-region')
  assert.equal(result.frame.supportId, 'ship-b')
  assert.equal(result.warnBeforeExit, true)
  assert.equal(result.controls, 'clear')
  assert.deepEqual(await fresh().commit(command, request), result)
  await assert.rejects(fresh().commit(party('a', 'reuse'), request), /Approved transfer unavailable/)

  const arrived = await runColl.findOne({ _id: 'run-a' })
  assert.equal(arrived.health, 47)
  assert.deepEqual(arrived.exposure, before.exposure)
  assert.deepEqual(arrived.progress, before.progress)
  assert.deepEqual(arrived.primaryItems, before.primaryItems)
  assert.deepEqual(arrived.carried.inventory.items, {})
  assert.deepEqual(arrived.carried.inventory.equipment.instances, [])
  assert.deepEqual(await db.collection('character_ship_ownership').find().sort({ _id: 1 }).toArray(), ownership)
  assert.equal(await db.collection('spawn_bindings').countDocuments({ runId: 'run-a', active: true }), 1)
  const loot = await db.collection('character_loot_outcomes').findOne({ _id: result.lootId })
  assert.deepEqual(loot.items, before.carried.inventory.items)
  assert.deepEqual(loot.equipment, before.carried.inventory.equipment.instances)
  assert.deepEqual(loot.frame, before.frame)
  assert.equal(loot.reason, 'stasis-transfer')

  const destination = id => ({ ...party('a', id), regionId: 'destination-region' })
  assert.deepEqual(await service.checkPodExit(destination('warn'), 'run-a', result.presenceRevision), { warnBeforeExit: true })
  const custody = new CharacterCustody(db, validateCarriedStock)
  const read = await runs.execute({ ...destination('read-stock'), intent: { kind: 'fixture-custody-read' } }, async records =>
    custody.read({ characterId: 'run-a', actorId: 'actor-a', regionId: 'destination-region', shipId: 'ship-a' }, records.session))
  assert.deepEqual(read.inventory.items, {})
  const equipment = freshEquipment(1)
  const [suit, module] = equipment.instances
  equipment.instances = [{ ...suit, location: { kind: 'inventory' } }, module]
  await runColl.updateOne({ _id: 'run-b' }, { $set: { 'carried.inventory.equipment': equipment } })
  const gift = { runId: 'run-a', donorRunId: 'run-b', gearId: suit.id, presenceRevision: result.presenceRevision,
    carriedRevision: arrived.carried.revision, donorCarriedRevision: 0 }
  await assert.rejects(service.acceptEquipment(destination('no-offer'), gift), /offer unavailable/)
  state.allowGift = true
  await service.acceptEquipment(destination('accept'), gift)
  await assert.rejects(service.acceptEquipment(destination('repeat'), gift), /custody revision/)
  assert.deepEqual((await runColl.findOne({ _id: 'run-a' })).carried.inventory.equipment.instances, equipment.instances)
  assert.deepEqual((await runColl.findOne({ _id: 'run-b' })).carried.inventory.equipment.instances, [])
})

test('offline occupant death, departure caches and relocation roll back together and survive process restart', async t => {
  const { db, uri, name, secret, clock, fresh, seed } = await setup(t)
  await seed('c', { offline: true, items: { biomass: 2 } })
  const service = fresh()
  const request = await approve(service, { podId: 'pod-c' })
  const command = party('a', 'commit')
  await db.command({ collMod: 'presence_records', validator: { revision: { $lte: 0 } }, validationLevel: 'moderate' })
  await assert.rejects(service.commit(command, request), { code: 121 })
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 0)
  assert.equal(await db.collection('character_terminal_outcomes').countDocuments(), 0)
  assert.equal(await db.collection('spawn_bindings').countDocuments({ runId: 'run-c', podId: 'pod-c', active: true }), 1)
  assert.equal((await db.collection('transfer_invitations').findOne({ _id: 'run-a' })).status, 'issued')
  await db.command({ collMod: 'presence_records', validator: {}, validationLevel: 'strict' })

  const child = fork(path.join(__dirname, 'stasis-transfer-fixture.cjs'), { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  t.after(() => { if (child.exitCode === null) child.kill() })
  const exited = once(child, 'exit')
  child.send({ uri, name, secret: secret.toString('hex'), milliseconds: +clock.now(), request: [command, request] })
  assert.deepEqual(await exited, [0, null])
  const result = await fresh().commit(command, request)
  assert.equal(result.offlineOutcome.cause, 'reassigned')
  assert.equal(result.offlineOutcome._id, 'run-c')
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 2)
  assert.equal(await db.collection('character_terminal_outcomes').countDocuments(), 1)
  const occupantLoot = await db.collection('character_loot_outcomes').findOne({ _id: result.offlineOutcome.lootId })
  assert.deepEqual(occupantLoot.items, { biomass: 2 })
  assert.equal(occupantLoot.frame.supportId, 'ship-c')
})

test('concurrent target claim and approved transfer do not both seize the pod', async t => {
  const { db, seed, pods, fresh } = await setup(t)
  await seed('c')
  const service = fresh()
  const request = await approve(service)
  const pending = await db.collection('stasis_pods').findOne({ _id: 'pod-b' })
  const results = await Promise.allSettled([
    service.commit(party('a', 'commit'), request),
    pods.commit(party('c', 'claim'), { kind: 'claim', podId: 'pod-b', expectedPodRevision: pending.revision }),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const binding = await db.collection('spawn_bindings').find({ podId: 'pod-b', active: true }).toArray()
  assert.equal(binding.length, 1)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), binding[0].runId === 'run-a' ? 1 : 0)
})

test('provisioned run claims, exits, reconnects, transfers, and cannot return after terminal loss', async t => {
  const { db, safe, runs, pods, fresh, owners, clock } = await setup(t)
  const manifest = {
    version: 1, id: 'scenario-starter', startingPlanetId: 'scenario-vesper',
    characterItems: { biomass: 2 }, cargoItems: { mineral: 5 }, cargoCapacityGrams: 50_000, cargoCapacitySlots: 12,
    core: { power: { version: 1, revision: 0, capacityQ: 120_000_000, safetyTargetQ: 0,
      freeQ: 30_000_000, safetyQ: 0, reservations: [] }, maxWatts: 10_000 },
    pod: { watts: 2, maximumDurability: 51_840_001, wearPerTick: 1, priority: 1 },
  }
  const deadline = new Date(Date.now() + 3600000)
  await db.collection('accounts').insertOne({ _id: 'account-d', status: 'active', verificationDeadline: deadline })
  await db.collection('sessions').insertOne({ _id: 'active-d', accountId: 'account-d', expiresAt: deadline })
  const provision = openStarterProvisioning(db, manifest, {
    ...owners,
    async allocate(_context, shipId) {
      return { version: 1, siteId: 'site-' + shipId, proofId: 'clear-start',
        landedScout: frame('planet-fixed', manifest.startingPlanetId),
        exteriorAvatar: { ...frame('planet-fixed', manifest.startingPlanetId), position: [8, 2, 3] },
        supportedPod: frame('ship-local', shipId) }
    },
    async verifyAllocation() { return true },
  }, clock)
  const step = (id, tick) => party('d', id, String(tick))
  const { runId, shipId } = await provision(step('starter-authority', 2), { operationId: 'starter' })
  const ship = await db.collection('ship_custody').findOne({ shipId })
  assert.equal((await safe.admit(step('admit', 2), runId, null)).frame.kind, 'planet-fixed')
  const podId = 'practice-pod'
  await runs.execute({ ...step('install-fixture-pod', 3), intent: { kind: 'fixture-installation' } }, async records => {
    await records.createPod(podId, shipId, frame('ship-local', shipId), startPodPower(podId, manifest.pod))
    await db.collection('fixture_flags').insertOne({ _id: podId, occupant: runId }, { session: records.session })
    return { podId }
  })
  await pods.commit(step('claim', 4), { podId, kind: 'claim', expectedPodRevision: 0 })
  const exit = { runId, podId, presenceRevision: 0 }
  const { confirmationId } = await safe.prepare(step('safe-prepare', 5), exit)
  const safeResult = await safe.confirm(step('safe-confirm', 6), exit, confirmationId, true)
  const returned = await safe.admit(step('safe-return', 7), runId, safeResult.presenceRevision)
  assert.equal(returned.frame.supportId, shipId)

  const unsafe = openUnsafeLogout(db, owners, catalog, clock)
  const intentional = await unsafe(step('unsafe-exit', 8), { runId, presenceRevision: returned.presenceRevision, carriedRevision: 0 })
  assert.equal(intentional.kind, 'offline')
  assert.ok(intentional.lootId)
  const afterUnsafe = await safe.admit(step('unsafe-return', 9), runId, intentional.presenceRevision)
  const grace = openDisconnectGrace(db, owners, 60, catalog, clock)
  const loss = await grace.disconnect(step('lost-first', 10), { runId, presenceRevision: afterUnsafe.presenceRevision })
  const resumed = await grace.reconnect(step('recovered-first', 11), { runId, presenceRevision: loss.presenceRevision })
  const second = await grace.disconnect(step('lost-second', 12), { runId, presenceRevision: resumed.presenceRevision })
  const expired = await grace.expire(step('expired-second', 3612), { runId, presenceRevision: second.presenceRevision })
  assert.equal(expired.kind, 'offline')
  const afterGrace = await safe.admit(step('after-grace', 3613), runId, expired.presenceRevision)

  const transfer = fresh()
  const request = await approve(transfer, { letter: 'd', runId, revision: afterGrace.presenceRevision, tick: '3700' })
  const old = step('stale-owner', 3701)
  old.tick.fence = 2
  await assert.rejects(transfer.commit(old, request), /not authorized/)
  const arrived = await transfer.commit(step('transfer', 3701), request)
  const pod = await db.collection('stasis_pods').findOne({ _id: arrived.podId })
  await pods.commit(step('destination-power-loss', 3702), { podId: pod._id, kind: 'power', expectedPodRevision: pod.revision })
  const current = await db.collection('characters').findOne({ _id: runId })
  assert.equal(current.status, 'alive')
  assert.equal((await db.collection('stasis_pods').findOne({ _id: pod._id })).status, 'disabled')
  await assert.rejects(grace.disconnect(step('old-snapshot', 3613), { runId, presenceRevision: afterGrace.presenceRevision }),
    /Disconnect presence changed/)
  const terminal = await unsafe(step('terminal-exit', 3703), { runId, presenceRevision: arrived.presenceRevision,
    carriedRevision: current.carried.revision })
  assert.equal(terminal.kind, 'terminal')
  assert.equal((await safe.admit(step('terminal-admission', 3704), runId, terminal.presenceRevision)).kind, 'terminal')
  const replacement = await provision(step('new-authority', 3705), { operationId: 'fresh-run' })
  assert.notEqual(replacement.runId, runId)
  assert.notEqual(replacement.shipId, shipId)
  assert.deepEqual(await db.collection('ship_custody').findOne({ shipId }), ship)
  assert.equal((await db.collection('characters').findOne({ _id: runId })).status, 'dead')
})

test('approved transfer competes with disconnect, and stale approvals cannot win reconnect or expiry', async t => {
  const { db, fresh, owners, clock } = await setup(t)
  const service = fresh()
  const grace = openDisconnectGrace(db, owners, 60, catalog, clock)
  const request = await approve(service)
  const at = (id, tick) => party('a', id, String(tick))
  const outcomes = await Promise.allSettled([
    grace.disconnect(at('disconnect', 4100), { runId: 'run-a', presenceRevision: 0 }),
    service.commit(at('transfer', 4100), request),
  ])
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
  if (outcomes[0].status === 'fulfilled') {
    const { presenceRevision } = outcomes[0].value
    const input = { runId: 'run-a', presenceRevision }
    const race = await Promise.allSettled([
      service.commit(at('racing-transfer', 7699), request),
      grace.reconnect(at('racing-reconnect', 7699), input),
      grace.expire(at('racing-expiry', 7700), input),
    ])
    assert.equal(race[0].status, 'rejected')
    assert.equal(race.slice(1).filter(result => result.status === 'fulfilled').length, 1)
  }
  assert.ok(await db.collection('character_loot_outcomes').countDocuments({ runId: 'run-a' }) <= 1)
})

test('rejected, expired and changed approvals cannot move items or consume the code', async t => {
  const { db, fresh, advance, state } = await setup(t)
  const service = fresh()
  const { invitations } = service
  const { code } = await invitations.generate(party('a', 'issue'), 'run-a', 0)
  async function submit(id) {
    const result = await invitations.submit(party('b', id), 'run-b', 'pod-b', code, 0)
    assert.equal(result.kind, 'pending')
    return result.request
  }
  const rejected = await submit('rejected')
  await invitations.review(party('a', 'reject'), rejected, 'reject')
  await assert.rejects(service.commit(party('a', 'commit-rejected'), rejected), /Approved transfer unavailable/)

  const expired = await submit('expiring')
  await invitations.review(party('a', 'approve-expiring'), expired, 'approve')
  advance(60_000)
  await assert.rejects(service.commit(party('a', 'commit-expired'), expired), /Approved transfer unavailable/)

  const changed = await submit('changing')
  await invitations.review(party('a', 'approve-changing'), changed, 'approve')
  state.accessRevision++
  await assert.rejects(service.commit(party('a', 'commit-changed'), changed), /facts changed/)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 0)
  assert.equal((await db.collection('transfer_invitations').findOne({ _id: 'run-a' })).status, 'issued')
  assert.equal((await db.collection('spawn_bindings').findOne({ runId: 'run-a', active: true })).podId, 'pod-a')
  const refreshed = await submit('refreshed')
  await invitations.review(party('a', 'approve-refreshed'), refreshed, 'approve')
  assert.equal((await service.commit(party('a', 'commit-refreshed'), refreshed)).kind, 'transferred')
})

test('a clear destination pod can be reassigned without killing its online assignee', async t => {
  const { db, fresh, seed } = await setup(t)
  await seed('c', { items: { biomass: 2 } })
  const service = fresh()
  const request = await approve(service, { podId: 'pod-c' })
  const result = await service.commit(party('a', 'commit'), request)
  assert.equal(result.podId, 'pod-c')
  assert.equal(result.offlineOutcome, null)
  assert.equal(await db.collection('spawn_bindings').countDocuments({ runId: 'run-c', active: true }), 0)
  const previous = await db.collection('characters').findOne({ _id: 'run-c' })
  assert.equal(previous.status, 'alive')
  assert.deepEqual(previous.carried.inventory.items, { biomass: 2 })
  assert.equal((await db.collection('presence_records').findOne({ _id: 'run-c' })).state, 'online')
  assert.equal(await db.collection('character_terminal_outcomes').countDocuments(), 0)
})
