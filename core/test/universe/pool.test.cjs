const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')
const { canonicalStarterSiteKey } = require('../../dist/characters/provisioning')
const { shipTransaction } = require('../../dist/ship/ship-custody')
const { migrateUniverse } = require('../../dist/universe/baseline')
const { fictionDefinition, fictionRecipe } = require('../../dist/universe/fiction')
const { claimPlace, openPool, places, readyPlaces } = require('../../dist/universe/pool')
const { LostPreparer, poolCounts, preparations, preparerLimits, preparerRecords, starterPreparer } = require('../../dist/universe/preparer')
const { startPreparer } = require('../../dist/universe/preparer-thread')
const { activeRelease, universePublisher } = require('../../dist/universe/store')
const { approvedWorlds } = require('../../dist/world/catalog')
const { openWorldRegistry } = require('../../dist/world/registry')

const region = { bodies: 60, radiusLy: 4, mostLy: 20 }
async function setting(t, { recipe = true } = {}) {
  const name = 'salimon_pool_' + randomUUID().replaceAll('-', '').slice(0, 16), client = await new MongoClient(localAuthMongoUri(), { serverSelectionTimeoutMS: 3000 }).connect(), db = client.db(name)
  t.after(async () => { await db.dropDatabase(); await client.close() })
  await requireLocalReplicaPrimary(client)
  await migrateUniverse({ mongodbUri: localAuthMongoUri(), mongodbDatabase: name })
  const publisher = universePublisher(db), { manifest } = await db.collection('universe_releases').findOne({ _id: 'universe-v1' })
  await publisher.publish({ ...manifest, id: 'universe-v2', recipe: fictionRecipe(fictionDefinition(manifest.layers)) })
  if (recipe) await publisher.activate('universe-v2', 'universe-v1')
  return { client, db, name, publisher, manifest }
}
const preparer = (db, options = {}) => starterPreparer(db, { prepared: 2, concurrent: 1, region, ...options })
/** What happens when a process dies: its lease ends by itself. */
const expire = db => preparerRecords(db).updateOne({ _id: 'preparer' }, { $set: { expiresAt: new Date(0) } })
const transaction = (client, work) => client.withSession(session => session.withTransaction(() => work(session), shipTransaction))
/** What registration does with a start, as far as the pool is concerned. */
const take = (client, db, place) => transaction(client, async session => {
  await claimPlace(db, place, { runId: randomUUID(), shipId: randomUUID(), at: new Date() }, session)
  await db.collection('starter_site_reservations').insertOne({ _id: canonicalStarterSiteKey(place.bodyId, place.siteId), shipId: 'ship' }, { session })
})

test('open starts are kept at their number, and no site is ever given twice', async t => {
  const { client, db } = await setting(t, { recipe: false }), { worlds } = await openWorldRegistry(approvedWorlds), regions = worlds.map(({ bundle }) => bundle.regionId)
  const empty = new Set(), supplied = async (_, siteId) => !empty.has(siteId), pool = openPool(db, worlds, regions, { supplied })
  assert.equal(await pool.reconcile(), 10)
  const first = await places(db).find().toArray(), per = regions.map(regionId => first.filter(place => place.regionId === regionId).length)
  assert.deepEqual([new Set(first.map(({ siteId }) => siteId)).size, per.sort()], [10, [2, 2, 3, 3]])
  // Two want the same one.
  const [place] = await readyPlaces(db, regions[0]), both = await Promise.allSettled([take(client, db, place), take(client, db, place)])
  assert.deepEqual(both.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
  await assert.rejects(client.withSession(session => claimPlace(db, place, { runId: 'a', shipId: 'b', at: new Date() }, session)), /transaction/)
  assert.deepEqual(await Promise.all([pool.refill(), pool.refill(), pool.refill()]), [10, 10, 10])
  // All of them go at the end. Each of the 64 sites was used once.
  for (;;) {
    const left = (await Promise.all(regions.map(regionId => readyPlaces(db, regionId)))).flat()
    if (!left.length) break
    await Promise.all(left.map(next => take(client, db, next)))
    await pool.refill()
  }
  const { open } = await poolCounts(db)
  assert.deepEqual([open, await db.collection('starter_site_reservations').countDocuments()], [{ ready: 0, claimed: 64, invalid: 0 }, 64])
  assert.equal(await openPool(db, worlds, regions, { supplied }).reconcile(), 0)
})

test('starts that no longer hold are replaced, also after a restart', async t => {
  const { db } = await setting(t, { recipe: false }), { worlds } = await openWorldRegistry(approvedWorlds), regions = worlds.slice(0, 2).map(({ bundle }) => bundle.regionId), empty = new Set()
  let at = Date.now()
  const options = { target: 4, supplied: async (_, siteId) => !empty.has(siteId), now: () => new Date(at) }, pool = openPool(db, worlds, regions, options)
  await pool.reconcile()
  const [refused, reserved, changed, other] = await places(db).find().sort({ _id: 1 }).toArray()
  await pool.refused([refused])
  await db.collection('starter_site_reservations').insertOne({ _id: canonicalStarterSiteKey(reserved.bodyId, reserved.siteId), shipId: 'before' })
  await places(db).updateOne({ _id: changed._id }, { $set: { 'publication.worldDigest': '0'.repeat(64) } })
  assert.equal(await openPool(db, worlds, regions, options).reconcile(), 4)
  const states = async () => Object.fromEntries((await places(db).find().toArray()).map(({ _id, state, reason }) => [_id, [state, reason]]))
  const now = await states()
  assert.deepEqual([now[refused._id], now[reserved._id], now[other._id]], [['invalid', 'unavailable'], ['invalid', 'reserved'], ['ready', null]])
  assert.ok(now[changed._id][0] === 'invalid' && now[changed._id][1] === 'publication')
  // A region that closes takes its starts along. What was only blocked can return later, and what somebody used cannot.
  for (const { bundle, sites } of worlds.slice(0, 1)) for (const { id } of sites) empty.add(id)
  at += 61_000
  const closed = openPool(db, worlds, regions.slice(1), { ...options, target: 16 }), left = await closed.reconcile(), used = reserved.regionId === regions[1] ? 1 : 0
  assert.equal(left, 16 - used)
  assert.equal(await places(db).countDocuments({ state: 'ready', regionId: regions[0] }), 0)
  assert.equal((await states())[reserved._id][0], 'invalid')
})

test('ten planets are prepared, used up and replaced, each with its own region and pins', async t => {
  const { db } = await setting(t), { worlds } = await openWorldRegistry(approvedWorlds), pool = openPool(db, worlds, [worlds[0].bundle.regionId], { supplied: async () => true })
  await pool.reconcile()
  const first = preparer(db, { prepared: 10, concurrent: 3 })
  assert.equal(await first.claim(), true)
  await first.reconcile()
  assert.equal(await first.fill(), 'full')
  const ready = await places(db).find({ place: 'prepared' }).toArray(), { digest } = await activeRelease(db)
  assert.deepEqual([ready.length, new Set(ready.map(({ bodyId }) => bodyId)).size, new Set(ready.map(({ catalog }) => catalog.neighborhood)).size], [10, 10, 10])
  for (const place of ready) {
    assert.deepEqual([place.state, place.claim, place.catalog.releaseDigest], ['ready', null, digest])
    assert.equal((await db.collection('universe_neighborhoods').findOne({ _id: place.catalog.neighborhood })).neighborhood.bodies.length, region.bodies)
  }
  // Nobody was created, and prepared starts are not open. The running planet got its region as well.
  for (const name of ['characters', 'ship_custody', 'stasis_pods', 'starter_site_reservations']) assert.equal(await db.collection(name).countDocuments(), 0)
  const counts = await poolCounts(db)
  assert.deepEqual([counts.open.ready, counts.prepared.ready, counts.preparations.ready, counts.preparer.held], [10, 10, 10, true])
  assert.deepEqual(await readyPlaces(db, ready[0].regionId), [])
  assert.equal((await places(db).distinct('catalog.neighborhood', { place: 'open' })).length, 1)
  // One planet is opened, and the documents of another one change.
  await places(db).updateOne({ _id: ready[0]._id }, { $set: { place: 'open' } })
  await db.collection('universe_starting_worlds').updateOne({ _id: ready[1].regionId }, [{ $set: { files: { $literal: {} } } }])
  await db.collection('universe_bodies').deleteOne({ _id: (await db.collection('universe_neighborhoods').findOne({ _id: ready[2].catalog.neighborhood })).neighborhood.bodies[0][1] })
  await expire(db)
  const next = preparer(db, { prepared: 10 })
  await next.claim()
  await next.reconcile()
  const faults = Object.fromEntries((await places(db).find({ place: 'prepared', state: 'invalid' }).toArray()).map(({ _id, reason }) => [_id, reason]))
  assert.deepEqual([faults[ready[1]._id], faults[ready[2]._id]], ['publication', 'catalog'])
  // The one before has lost its place and can write nothing any more.
  await assert.rejects(first.renew(), LostPreparer)
  assert.equal(await next.fill(), 'full')
  const again = await places(db).find({ place: 'prepared', state: 'ready' }).toArray()
  assert.equal(again.length, 10)
  assert.equal(again.some(({ bodyId }) => ready.slice(0, 3).some(place => place.bodyId === bodyId)), false)
})

test('a preparer that dies at any point leaves nothing half done, and the next one goes on', async t => {
  const { db } = await setting(t)
  for (const [index, point] of ['claimed', 'reconciled', 'chosen', 'stored', 'published'].entries()) {
    await expire(db)
    const dying = preparer(db, { prepared: index + 1, step: async step => { if (step === point) throw new LostPreparer() } })
    await assert.rejects((async () => { await dying.claim(); await dying.reconcile(); await dying.fill() })(), LostPreparer)
    assert.equal(await preparer(db).claim(), false)
    const ready = await places(db).find({ state: 'ready' }).toArray()
    for (const { regionId } of ready) assert.ok(await db.collection('universe_starting_worlds').findOne({ _id: regionId }))
    await expire(db)
    const next = preparer(db, { prepared: index + 1 })
    await next.claim()
    await next.reconcile()
    assert.equal(await preparations(db).countDocuments({ state: 'preparing' }), 0)
    assert.equal(await next.fill(), 'full')
    assert.equal(await places(db).countDocuments({ state: 'ready' }), index + 1)
  }
  // It finished every planet that it had begun, so none was lost or doubled.
  assert.deepEqual((await poolCounts(db)).preparations, { preparing: 0, waiting: 0, ready: 5, failed: 0 })
})

test('failures wait longer and longer, and a missing recipe or an outage only stops the preparation', async t => {
  const { client, db, publisher, name } = await setting(t, { recipe: false })
  const idle = preparer(db)
  await idle.claim()
  await idle.reconcile()
  assert.equal(await idle.fill(), 'no-recipe')
  await publisher.activate('universe-v2', 'universe-v1')
  await expire(db)
  let at = Date.now(), broken = true
  const flaky = preparer(db, { prepared: 1, limits: { ...preparerLimits, attempts: 3 }, now: () => new Date(at), step: async step => { if (broken && step === 'chosen') throw Object.assign(Error('Secret address'), { code: 'ECONNREFUSED' }) } })
  await flaky.claim()
  await flaky.reconcile()
  const waits = []
  for (let round = 0; round < 3; round++) {
    assert.equal(await flaky.fill(), 'preparing')
    // It does not try others meanwhile.
    if (round < 2) assert.equal(await flaky.fill(), 'preparing')
    const [job, ...more] = await preparations(db).find().toArray()
    assert.deepEqual([more.length, job.attempts, JSON.stringify(job).includes('Secret')], [0, round + 1, false])
    waits.push(job.nextAttemptAt.getTime() - at)
    at = job.nextAttemptAt.getTime()
    if (round === 1) broken = false
    if (round === 1) break
  }
  assert.deepEqual(waits, [5000, 10000])
  assert.equal(await flaky.fill(), 'full')
  assert.equal((await poolCounts(db)).preparer.lastFailure.category.length > 0, true)
  // In its own thread it starts, works and ends with the process that runs the game.
  await expire(db)
  const thread = startPreparer({ uri: localAuthMongoUri(), database: name, settings: { open: 10, prepared: 1, concurrent: 1 } })
  const until = async (done, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) if (await done()) return true; return false }
  assert.ok(await until(async () => (await poolCounts(db)).preparer.status === 'full'))
  await thread.close()
  const { preparer: last } = await poolCounts(db)
  assert.deepEqual([last.status, last.held], ['stopped', false])
})
