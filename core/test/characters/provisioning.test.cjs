const assert = require('node:assert/strict')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { openStarterProvisioning, validateCarriedStock } = require('../../dist/characters/provisioning.js')
const { openCanonicalStarterProvisioning } = require('../../dist/characters/canonical-starter-allocation.js')
const { openPublishedStarterProvisioning } = require('../../dist/characters/published-starter.js')
const { openCheckpointedSimulation } = require('../../dist/simulation/runtime.js')
const { openStarterCatalog, openWorldCatalog, starterWorldPublication } = require('../../dist/world/catalog.js')
const { shipKey } = require('../../dist/ship/ship-custody.js')
const { RunPersistence } = require('../../dist/characters/run-persistence.js')
const { fixture, frame, command } = require('./fixture.cjs')
const { start: startSimulation, limits, physicalFixture } = require('../simulation/checkpoint-worker.cjs')

const manifest = {
  version: 1, id: 'fixture-starter', startingPlanetId: 'fixture-vesper',
  characterItems: { biomass: 2 }, cargoItems: { mineral: 5 }, cargoCapacityGrams: 50_000, cargoCapacitySlots: 12,
  core: { power: { version: 1, revision: 0, capacityQ: 120_000_000, safetyTargetQ: 0,
    freeQ: 30_000_000, safetyQ: 0, reservations: [] }, maxWatts: 10_000, systemsWatts: 0 },
  pod: { watts: 2, maximumDurability: 51_840_001, wearPerTick: 1, priority: 1 },
}
const now = new Date('2026-12-18T10:00:00Z')
const clock = { now: () => now }
const { accountId, actorId, regionId, tick } = command('irrelevant')
const admission = { accountId, actorId, regionId, tick, sessionId: 'active-session' }

async function seedB1(db, { accountId, sessionId } = admission) {
  const deadline = new Date(+now + 3600_000)
  await db.collection('accounts').insertOne({ _id: accountId, status: 'active', verificationDeadline: deadline })
  await db.collection('sessions').insertOne({ _id: sessionId, accountId, expiresAt: deadline })
}

function owner(env, db = env.db) {
  return {
    ...env.authority(db),
    async allocate(context, shipId) {
      return { version: 1, siteId: 'site-' + shipId, proofId: 'fixture-clearance',
        landedScout: frame('planet-fixed', manifest.startingPlanetId),
        exteriorAvatar: { ...frame('planet-fixed', manifest.startingPlanetId), position: [8, 2, 3] },
        supportedPod: frame('ship-local', shipId) }
    },
    async verifyAllocation(site) { return site.proofId === 'fixture-clearance' },
  }
}

test('provisioning validates configured supply and exact starting constraints', async t => {
  const env = await fixture(t)
  for (const invalid of [{ ...manifest, version: 2 }, { ...manifest, characterItems: { mineral: 11 } },
    { ...manifest, cargoItems: { unknown: 1 } }, { ...manifest, cargoItems: { mineral: 1.5 } },
    { ...manifest, pod: { ...manifest.pod, watts: 80_000_000 } }]) {
    assert.throws(() => openStarterProvisioning(env.db, invalid, owner(env), clock))
  }
})

test('authoritative starter commit is exactly once across competing requests and lost acknowledgement', async t => {
  const env = await fixture(t)
  const { db } = env
  await seedB1(db)
  const provision = openStarterProvisioning(db, manifest, owner(env), clock)
  const same = { operationId: 'new-run' }
  const [first, retry] = await Promise.all([provision(admission, same), provision(admission, same)])
  assert.deepEqual(retry, first)
  for (const collection of ['characters', 'ship_custody', 'character_ship_ownership', 'stasis_pods',
    'spawn_bindings', 'starter_site_reservations', 'character_operation_receipts']) {
    assert.equal(await db.collection(collection).countDocuments(), 1)
  }
  const run = await db.collection('characters').findOne({ _id: first.runId })
  const pod = await db.collection('stasis_pods').findOne({ _id: first.podId })
  assert.equal(run.ownedShipId, first.shipId)
  assert.equal(run.frame.kind, 'planet-fixed')
  assert.deepEqual(run.carried.inventory.items, manifest.characterItems)
  assert.equal(pod.frame.supportId, run.ownedShipId)
  assert.equal(pod.power.operational, true)
  const scout = await db.collection('ship_custody').findOne({ shipId: first.shipId })
  assert.equal(scout.state.starter.runId, first.runId)
  assert.equal(scout.state.starter.landed.kind, 'planet-fixed')
  assert.notDeepEqual(scout.state.starter.landed.position, run.frame.position)
  assert.deepEqual(Object.values(scout.state.stores)[0].items, manifest.cargoItems)
  await assert.rejects(provision(admission, { operationId: 'competing' }), /living run/)
  const fresh = new MongoClient(env.uri)
  t.after(() => fresh.close())
  const freshDb = fresh.db(env.name)
  const restartedPorts = owner(env, freshDb)
  const restarted = openStarterProvisioning(freshDb, manifest,
    { ...restartedPorts, allocate: () => assert.fail('receipt must not allocate') }, clock)
  assert.deepEqual(await restarted(admission, same), first)
  const lifecycle = new RunPersistence(db, owner(env), validateCarriedStock)
  await lifecycle.execute(command('terminal'), async records =>
    (await records.terminate(await records.run(first.runId), await records.bindingForRun(first.runId),
      await records.pod(first.podId), 'destroyed', { capacityGrams: 10_000, capacitySlots: 12, items: {}, quantities: {} })).outcome)
  const second = await provision(admission, { operationId: 'fresh-after-death' })
  for (const key of ['runId', 'shipId', 'podId', 'bindingId']) assert.notEqual(first[key], second[key])
  const newRun = await db.collection('characters').findOne({ _id: second.runId })
  assert.notEqual(run.carried.inventory.equipment.instances[0].id, newRun.carried.inventory.equipment.instances[0].id)
  assert.equal((await lifecycle.historicalShip(first.runId))._id, first.shipId)
  assert.deepEqual(await restarted(admission, same), first)
})

test('competing accounts cannot reserve the same site or keep partial custody', async t => {
  const env = await fixture(t)
  const { db } = env
  const second = { ...admission, accountId: 'account-b', actorId: 'actor-b', sessionId: 'second-session' }
  await seedB1(db)
  await seedB1(db, second)
  const ports = owner(env)
  const provision = openStarterProvisioning(db, manifest, { ...ports,
    async allocate(context, shipId) {
      const allocation = await ports.allocate(context, shipId)
      return { ...allocation, siteId: 'same-site' }
    },
  }, clock)
  const competitors = [admission, second]
  const request = { operationId: 'claim-site' }
  const results = await Promise.allSettled(competitors.map(context => provision(context, request)))
  const winner = results.findIndex(result => result.status === 'fulfilled')
  assert.notEqual(winner, -1)
  const rejected = results[1 - winner]
  assert.equal(rejected.status, 'rejected')
  assert.equal(rejected.reason.code, 11000)
  for (const collection of ['characters', 'ship_custody', 'character_ship_ownership', 'stasis_pods',
    'spawn_bindings', 'starter_site_reservations', 'character_operation_receipts']) {
    assert.equal(await db.collection(collection).countDocuments(), 1)
  }
  const [reservation] = await db.collection('starter_site_reservations').find().toArray()
  assert.equal(reservation.shipId, results[winner].value.shipId)
  assert.deepEqual(await provision(competitors[winner], request), results[winner].value)
})

test('canonical allocator gates distance, nonoverlap and endurance before allocating verified sites', async t => {
  const env = await fixture(t)
  const { db } = env
  const second = { ...admission, accountId: 'account-b', actorId: 'actor-b', sessionId: 'second-session' }
  await seedB1(db)
  await seedB1(db, second)
  const { startingPlanetId: planetId, ...supply } = manifest
  const qualified = { ...supply, version: 2, startingPlanetIds: [planetId] }
  const site = { siteId: 'site-a', proofId: 'fixture-proof', regionId,
    scout: [1, 2, 3], avatar: [8, 2, 3], pod: [1, 2, 3], clearanceRadiusM: 10 }
  const planet = { planetId, earthDistanceLy: [40, 41], sites: [site] }
  const publication = { version: 1, manifestId: qualified.id, planets: [planet],
    world: { revision: 'qualified-fixture', worldDigest: 'a'.repeat(64), motionDigest: 'b'.repeat(64) } }
  const start = () => startSimulation(db, () => 0n, '0', undefined, region => [{ ...region, id: regionId }])
  let runtime = await start()
  try {
    const stamp = () => {
      const { tick, fence } = runtime.metrics()[regionId]
      return { tick, fence }
    }
    const ports = { ...env.authority(db), authorize: (request, session) =>
      request.actorId === request.accountId.replace('account', 'actor') &&
        runtime.lockCurrentTick(request.regionId, request.tick, session), verifySite }
    let physicalProof = false
    async function verifySite(world, manifestId, allocation, context, session) {
      assert.deepEqual(world, publication.world)
      assert.equal(manifestId, qualified.id)
      assert.equal(allocation.proofId, site.proofId)
      assert.equal(allocation.landedScout.supportId, planetId)
      assert.equal(context.regionId, regionId)
      assert.ok(session.inTransaction())
      return physicalProof
    }
    for (const range of [[39.99, 42], [74, 75.01], [45, 44]]) {
      assert.throws(() => openCanonicalStarterProvisioning(db, qualified,
        { ...publication, planets: [{ ...planet, earthDistanceLy: range }] }, ports, clock), /Unqualified canonical starting planet/)
    }
    assert.throws(() => openCanonicalStarterProvisioning(db, qualified, { ...publication, planets: [{ ...planet,
      sites: [site, { ...site, siteId: 'site-b' }],
    }] }, ports, clock), /overlapping starter site/)
    assert.throws(() => openCanonicalStarterProvisioning(db, { ...qualified,
      pod: { ...qualified.pod, maximumDurability: qualified.pod.maximumDurability - 1 },
    }, publication, ports, clock), /ten-day endurance/)

    const provision = openCanonicalStarterProvisioning(db, qualified, publication, ports, clock)
    const request = { operationId: 'canonical-site' }
    await assert.rejects(provision(admission, request), /not authorized/)
    const tick = stamp()
    await assert.rejects(provision({ ...admission, tick }, request), /starting site unavailable/)
    assert.equal(await db.collection('characters').countDocuments(), 0)
    physicalProof = true
    const competitors = [admission, second].map(context => ({ ...context, tick }))
    const results = await Promise.allSettled(competitors.map(context => provision(context, request)))
    const winner = results.findIndex(result => result.status === 'fulfilled')
    assert.notEqual(winner, -1)
    assert.equal(results[1 - winner].status, 'rejected')
    assert.match(results[1 - winner].reason.message, /starting site unavailable/)
    physicalProof = false
    await runtime.close()
    runtime = await start()
    await assert.rejects(provision(competitors[winner], request), /not authorized/)
    assert.deepEqual(await provision({ ...competitors[winner], tick: stamp() }, request), results[winner].value)
    assert.equal(await db.collection('characters').countDocuments(), 1)
    assert.equal(await db.collection('starter_site_reservations').countDocuments(), 1)

    const successorDb = new MongoClient(env.uri)
    t.after(() => successorDb.close())
    const reopened = successorDb.db(db.databaseName)
    const successorRegion = 'outpost-successor'
    await reopened.collection('fixture_owner').insertOne({ _id: successorRegion, fence: 1, advances: 0 })
    const relocated = { ...publication, planets: [{ ...planet, sites: [{ ...site, regionId: successorRegion }] }] }
    const restarted = openCanonicalStarterProvisioning(reopened, qualified, relocated, {
      ...env.authority(reopened), verifySite: async () => assert.fail('A reserved canonical site must not be reallocated'),
    }, clock)
    await assert.rejects(restarted({ ...competitors[1 - winner], regionId: successorRegion, tick: { fence: 1, tick: '2' } }, request),
      /starting site unavailable/)
    assert.equal(await reopened.collection('characters').countDocuments(), 1)
    assert.equal(await reopened.collection('ship_custody').countDocuments(), 1)
    assert.equal(await reopened.collection('stasis_pods').countDocuments(), 1)
    assert.equal(await reopened.collection('starter_site_reservations').countDocuments(), 1)
  } finally { await runtime.close() }
})

test('compiled starter publication provisions a clear, stocked site in the bundled 41.38-light-year world', async t => {
  const { db } = await fixture(t)
  await seedB1(db)
  const second = { ...admission, accountId: 'account-b', actorId: 'actor-b', sessionId: 'second-session' }
  await seedB1(db, second)
  const region = 'starter-s000007'
  const catalog = await openWorldCatalog(starterWorldPublication)
  const source = catalog.requireSource(starterWorldPublication)
  const epoch = source.referenceEpoch
  const runtime = await openCheckpointedSimulation(db, starterWorldPublication, { epoch, liveTick: '0', monotonicNs: 0n },
    limits, [{ ...physicalFixture(db), id: region }], () => 0n)
  try {
    const { tick, fence } = runtime.metrics()[region]
    const context = { ...admission, regionId: region, tick: { tick, fence } }
    let available = false
    const provision = openPublishedStarterProvisioning(db, await openStarterCatalog(), {
      authorize: (request, session) => runtime.lockCurrentTick(request.regionId, request.tick, session),
      validateFrame: async frame => frame.regionId === region,
      verifyClearance: async (_site, _context, session) => session.inTransaction() && available,
    }, clock)
    const request = { operationId: 'published-start' }
    await assert.rejects(provision(context, request), /starting site unavailable/)
    const siteId = `site:${source.arrival.bodyId}:arrival`
    const { sites } = (await openStarterCatalog()).world.starter
    const spent = sites.map(site => site.resources[0]).filter(id => id !== 'starter-s000007:east:mineral')
    await db.collection('world_outcrop_depletion').insertMany(spent.map(outcropId => ({ _id: shipKey(siteId, outcropId),
      siteId, outcropId, publication: starterWorldPublication, removedGrams: source.arrivalOutcrop(outcropId).initialGrams })))
    available = true
    const result = await provision(context, request)
    const run = await db.collection('characters').findOne({ _id: result.runId })
    const ship = await db.collection('ship_custody').findOne({ shipId: result.shipId })
    const pod = await db.collection('stasis_pods').findOne({ _id: result.podId })
    assert.equal(ship.state.starter.siteId, 'starter-s000007:east')
    assert.equal(run.frame.supportId, source.arrival.bodyId)
    assert.deepEqual(run.frame.position, source.terrain.surfacePointM([30, 14]))
    assert.deepEqual(ship.state.starter.landed.position, source.terrain.surfacePointM([30, 0]))
    assert.deepEqual(pod.frame.position, [-2.2, 0, 0.5])
    assert.equal(pod.power.operational, true)
    assert.deepEqual(await provision(context, request), result)
    await assert.rejects(provision({ ...context, accountId: second.accountId, actorId: second.actorId,
      sessionId: second.sessionId }, request), /starting site unavailable/)
    assert.equal(await db.collection('starter_site_reservations').countDocuments(), 1)

    // Replenish the zone and let more accounts compete than it has sites left.
    await db.collection('world_outcrop_depletion').deleteMany({})
    const crowd = Array.from({ length: 17 }, (_, index) => ({ ...context, accountId: 'crowd-' + index,
      actorId: 'crowd-actor-' + index, sessionId: 'crowd-session-' + index }))
    for (const entry of crowd) await seedB1(db, entry)
    let waiting = crowd
    while (waiting.length) {
      const results = await Promise.allSettled(waiting.map(entry => provision(entry, request)))
      // Two accounts that pick one site collide on its reservation, and the loser can try again.
      const contested = waiting.filter((_, index) => results[index].reason?.code === 11000)
      for (const { reason } of results) if (reason && reason.code !== 11000) assert.match(reason.message, /starting site unavailable/)
      assert.ok(contested.length < waiting.length)
      waiting = contested
    }
    const ships = await db.collection('ship_custody').find().toArray()
    assert.equal(ships.length, 16)
    assert.deepEqual(ships.map(entry => entry.state.starter.siteId).sort(), sites.map(site => site.id).sort())
    assert.equal(await db.collection('characters').countDocuments(), 16)
  } finally { await runtime.close() }
})

test('missing authority, unverified site and failed ship insert abort every aggregate', async t => {
  const env = await fixture(t)
  const { db } = env
  const ports = owner(env)
  const provision = openStarterProvisioning(db, manifest, ports, clock)
  const request = { operationId: 'retry' }
  await assert.rejects(provision(admission, request), /not authorized/)
  await seedB1(db)
  await assert.rejects(provision({ ...admission, sessionId: 'other' }, request), /not authorized/)
  await assert.rejects(provision({ ...admission, tick: { fence: 2, tick: '2' } }, request), /not authorized/)
  await assert.rejects(provision(admission, { ...request, shipId: 'forged' }), /Invalid provisioning request/)
  await assert.rejects(openStarterProvisioning(db, manifest, { ...ports, allocate: async () => null }, clock)
    (admission, request), /unavailable/)
  await assert.rejects(openStarterProvisioning(db, manifest, { ...ports, verifyAllocation: async () => false }, clock)
    (admission, request), /Unverified/)
  await db.createCollection('ship_custody', { validator: { requiredByFixture: true } })
  await assert.rejects(provision(admission, request), { code: 121 })
  for (const collection of ['characters', 'ship_custody', 'character_ship_ownership', 'stasis_pods',
    'spawn_bindings', 'starter_site_reservations', 'character_operation_receipts']) {
    assert.equal(await db.collection(collection).countDocuments(), 0)
  }
  await db.command({ collMod: 'ship_custody', validator: {} })
  const result = await provision(admission, request)
  assert.equal(await db.collection('characters').countDocuments({ _id: result.runId }), 1)
})
