const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')
const { baselineLayer, migrateUniverse, publishBaseline } = require('../../dist/universe/baseline')
const { activeRelease, applyUniverseIndexes, openRelease, universePublisher } = require('../../dist/universe/store')
const { distanceBetween, sectorsAround } = require('../../dist/universe/coordinates')
const { fictionDefinition, fictionRecipe } = require('../../dist/universe/fiction')
const { openUniverse } = require('../../dist/universe/universe')
const { applyNeighborhoodIndexes, neighborhoodStore, resolveNeighborhood } = require('../../dist/universe/neighborhoods')
const { REFERENCE_EPOCH } = require('../../dist/universe/records')
const { universeResolver } = require('../../dist/universe/spatial')
const { candidates } = require('./galaxy-fixture.cjs')
const { canonicalDigest } = require('../../dist/universe/canonical')

async function database(t) {
  const client = await new MongoClient(localAuthMongoUri(), { serverSelectionTimeoutMS: 3000 }).connect(), name = 'salimon_universe_' + randomUUID().replaceAll('-', '').slice(0, 16), db = client.db(name)
  t.after(async () => { await db.dropDatabase(); await client.close() })
  await requireLocalReplicaPrimary(client)
  await applyUniverseIndexes(db)
  return { db, name, publisher: universePublisher(db) }
}
/** A second layer with one real system, as an import would stage it. */
const observed = (id = 'nearby-v1', star = 'barnard') => {
  const systemId = 'salimon-real:' + star, none = { name: null, state: null, orbit: null, quantities: {}, seeds: {}, documents: [] }
  const alias = suffix => [{ source: 'gaia', release: 'dr3', id: star + suffix }]
  return { id, kind: 'observed', models: [], sources: [{ id: 'gaia-dr3', release: 'dr3', query: 'select 1', artifacts: ['a'.repeat(64)], retrievedAt: '2027-01-01T00:00:00Z', attribution: 'ESA Gaia DPAC', use: 'unreviewed' }],
    records: [{ schema: 1, ...none, id: systemId, kind: 'system', systemId, parentId: null, basis: 'observed', aliases: alias(':system'),
      state: { frame: 'galactocentric-v1', epoch: { day: 16801, nanos: 0, scale: 'tt' }, position: { cell: [230000001, 0, 0], offsetM: [0, 0, 0] }, velocityMps: null, basis: 'observed', from: 'gaia-dr3', errorM: 1e12 } },
    { schema: 1, ...none, id: systemId + '.a', kind: 'star', systemId, parentId: systemId, basis: 'observed', aliases: alias('') }] }
}

test('the bundled worlds become the first release once, and a repeated migration changes nothing', async t => {
  const { db, name } = await database(t), config = { mongodbUri: localAuthMongoUri(), mongodbDatabase: name }
  await Promise.all([migrateUniverse(config), migrateUniverse(config)])
  const head = await activeRelease(db), all = async () => JSON.stringify(await Promise.all(['universe_heads', 'universe_releases', 'universe_layers', 'universe_partitions', 'universe_activations'].map(async name => await db.collection(name).find().sort({ _id: 1 }).toArray())))
  const before = await all()
  await migrateUniverse(config)
  assert.equal(await all(), before)
  assert.deepEqual([head.release, head.sequence, await db.collection('universe_activations').countDocuments()], ['universe-v1', 1, 1])
  const universe = await openRelease(db, head), { records } = await baselineLayer()
  // Every record comes back from the database as it went in.
  for (const record of records) assert.deepEqual(await universe.byId(record.id), record)
  const systemId = 'salimon-fiction:awakening.s000007', system = await universe.system(systemId)
  assert.deepEqual(system.map(({ id }) => id), records.filter(record => record.systemId === systemId).map(({ id }) => id).sort())
  const around = await universe.children(systemId + '.star', { limit: 2 }), rest = await universe.children(systemId + '.star', { after: around[1].id })
  assert.deepEqual([...around, ...rest].map(({ id }) => id), system.filter(({ parentId }) => parentId === systemId + '.star').map(({ id }) => id))
  assert.equal(await universe.byId('salimon-fiction:awakening.s000008'), null)
  const sectors = new Set((await db.collection('universe_partitions').find().toArray()).map(({ sector }) => sector))
  let counted = 0
  for (const sector of sectors) counted += (await universe.sector(sector)).length
  assert.equal(counted, records.length)
  assert.deepEqual(await universe.sector('0_0_0'), [])
})

test('reads use their indexes and stay bounded', async t => {
  const { db } = await database(t)
  await publishBaseline(db)
  const records = db.collection('universe_records'), layer = { $in: ['awakening-v1'] }
  for (const [filter, index, sort] of [[{ id: 'salimon-fiction:awakening.s000007.p00', layer }, 'v1_record_id'], [{ systemId: 'salimon-fiction:awakening.s000007', layer }, 'v1_record_system'],
    [{ parentId: 'salimon-fiction:awakening.s000007.star', layer, id: { $gt: '' } }, 'v1_record_parent', { id: 1 }], [{ layer, sector: '3514_0_0' }, 'v1_record_sector'],
    [{ aliases: 'x', layer }, 'v1_record_alias'], [{ layer, kind: 'star' }, 'v1_record_kind']]) {
    const { queryPlanner, executionStats } = await records.find(filter).sort(sort ?? {}).explain('executionStats')
    assert.match(JSON.stringify(queryPlanner.winningPlan), new RegExp(index))
    assert.doesNotMatch(JSON.stringify(queryPlanner.winningPlan), /COLLSCAN|"SORT"/)
    assert.ok(executionStats.totalDocsExamined <= executionStats.nReturned, index)
  }
})

test('a staged layer and release stay invisible until their activation, which can be taken back', async t => {
  const { db, publisher } = await database(t), first = await publishBaseline(db), baseline = await publisher.stageLayer(await baselineLayer())
  const layer = await publisher.stageLayer(observed()), next = { schema: 1, id: 'universe-v2', layers: [baseline, layer], recipe: null }
  await publisher.publish(next)
  assert.deepEqual(await activeRelease(db), first)
  assert.equal(await (await openRelease(db, first)).byId('salimon-real:barnard'), null)
  // Two of them compete, and one with an old view loses.
  const outcomes = await Promise.allSettled([publisher.activate('universe-v2', 'universe-v1'), publisher.activate('universe-v2', null)])
  assert.ok(outcomes.some(({ status }) => status === 'fulfilled'))
  const second = await activeRelease(db)
  assert.deepEqual([second.release, second.sequence], ['universe-v2', 2])
  await assert.rejects(publisher.activate('universe-v1', 'universe-v1'), /Another catalog release/)
  const universe = await openRelease(db, second)
  assert.equal((await universe.byAlias({ source: 'gaia', release: 'dr3', id: 'barnard' })).id, 'salimon-real:barnard.a')
  // The same name in another release of the source is another name.
  assert.equal(await universe.byAlias({ source: 'gaia', release: 'dr4', id: 'barnard' }), null)
  assert.ok(await universe.byId('salimon-fiction:awakening.s000007.p00'))
  // A migration in the meantime does not go back to the bundled release. Only the operator does.
  assert.deepEqual(await publishBaseline(db), second)
  const back = await publisher.activate('universe-v1', 'universe-v2')
  assert.deepEqual([back.sequence, back.digest], [3, first.digest])
  assert.equal(await (await openRelease(db, back)).byId('salimon-real:barnard'), null)
  assert.deepEqual((await db.collection('universe_activations').find().sort({ _id: 1 }).toArray()).map(({ previous, release }) => [previous, release]),
    [[null, 'universe-v1'], ['universe-v1', 'universe-v2'], ['universe-v2', 'universe-v1']])
})

test('an interrupted layer goes on where it ended, and never with other content', async t => {
  const { db, publisher } = await database(t), records = db.collection('universe_records')
  await publishBaseline(db)
  const input = observed(), lost = universePublisher(new Proxy(db, { get: (target, key) => key === 'collection' ? name => name === 'universe_partitions' ? { insertMany: async () => { throw Error('connection lost') } } : target.collection(name)
    : typeof target[key] === 'function' ? target[key].bind(target) : target[key] }))
  await assert.rejects(lost.stageLayer(input), /connection lost/)
  assert.equal(await records.countDocuments({ layer: input.id }), 2)
  const pending = { id: input.id, digest: (await db.collection('universe_layers').findOne({ _id: input.id })).digest }
  await assert.rejects(publisher.publish({ schema: 1, id: 'universe-v2', layers: [pending], recipe: null }), /not complete/)
  await assert.rejects(publisher.stageLayer({ ...input, records: observed(input.id, 'proxima').records }), /other content/)
  assert.deepEqual(await publisher.stageLayer(input), pending)
  assert.deepEqual(await publisher.stageLayer(input), pending)
  // What no release needs can go. What one needs cannot.
  await publisher.stageLayer(observed('refused-v1', 'proxima'))
  await publisher.discardLayer('refused-v1')
  await publisher.discardLayer('refused-v1')
  assert.equal(await records.countDocuments({ layer: 'refused-v1' }), 0)
  await assert.rejects(publisher.discardLayer('awakening-v1'), /needs this/)
})

test('a release with doubled, shared, missing or changed parts is refused', async t => {
  const { db, publisher } = await database(t)
  const a = await publisher.stageLayer(observed()), same = await publisher.stageLayer({ ...observed('copy-v1') })
  const publish = (layers, more = {}) => publisher.publish({ schema: 1, id: 'universe-v9', layers, recipe: null, ...more })
  await assert.rejects(publish([a, same]), /Two layers/)
  const other = observed('shared-v1', 'proxima')
  other.records[1] = { ...other.records[1], aliases: observed().records[1].aliases }
  await assert.rejects(publish([a, await publisher.stageLayer(other)]), /share the alias/)
  const orphan = observed('orphan-v1', 'proxima')
  await assert.rejects(publish([await publisher.stageLayer({ ...orphan, records: orphan.records.slice(1) })]), /no parent/)
  await assert.rejects(publish([{ ...a, digest: 'b'.repeat(64) }]), /not complete/)
  await assert.rejects(publish([a, a]), /Invalid catalog release/)
  await assert.rejects(publish([a], { recipe: { id: 'r', digest: 'c'.repeat(64), definition: { seed: '1' } } }), /Invalid catalog release/)
  const recipe = { id: 'r', digest: canonicalDigest('recipe', { seed: '1' }), definition: { seed: '1' } }
  await publish([a], { recipe })
  await assert.rejects(publish([a]), /other content/)
  await assert.rejects(publisher.activate('universe-v8', null), /Unknown/)
})

test('anything that changed in the database afterwards is refused instead of used', async t => {
  const { db } = await database(t), head = await publishBaseline(db), id = 'salimon-fiction:awakening.s000007.p00', filter = { id }
  const records = db.collection('universe_records'), partitions = db.collection('universe_partitions')
  const universe = await openRelease(db, head), stored = await records.findOne(filter)
  const refused = async reason => {
    await assert.rejects(universe.byId(id), reason)
    await assert.rejects(universe.sector(stored.sector), /changed|incomplete/)
  }
  await records.updateOne(filter, { $set: { 'record.quantities.radiusM.value': 1 } })
  await refused(/record is changed/)
  // Not even together with its own digest.
  const { recordDigest } = require('../../dist/universe/records')
  const forged = (await records.findOne(filter)).record
  await records.updateOne(filter, { $set: { digest: recordDigest(forged) } })
  await refused(/record is changed/)
  await records.replaceOne(filter, stored)
  assert.ok(await universe.byId(id))
  const partition = await partitions.findOne({ sector: stored.sector, part: stored.part })
  await partitions.deleteOne({ _id: partition._id })
  await refused(/partition is missing/)
  await partitions.insertOne({ ...partition, entries: partition.entries.slice(1) })
  await refused(/partition is missing or changed/)
  await partitions.replaceOne({ _id: partition._id }, partition)
  await records.deleteOne(filter)
  await assert.rejects(universe.sector(stored.sector), /incomplete/)
  assert.equal(await universe.byId(id), null)
  await records.insertOne(stored)
  await db.collection('universe_layers').updateOne({ _id: 'awakening-v1' }, { $set: { 'manifest.records': 1 } })
  await assert.rejects(openRelease(db, head), /layer is missing or changed/)
  await assert.rejects(openRelease(db, { ...head, digest: 'd'.repeat(64) }), /release is missing or changed/)
})

test('a release with a recipe resolves every body, and writing one down changes nothing', async t => {
  const { db, publisher } = await database(t), { manifest } = await (async () => { await publishBaseline(db); return db.collection('universe_releases').findOne({ _id: 'universe-v1' }) })()
  const recipe = fictionRecipe(fictionDefinition(manifest.layers)), v2 = { ...manifest, id: 'universe-v2', recipe }
  await publisher.publish(v2)
  const universe = await openUniverse(db, await publisher.activate('universe-v2', 'universe-v1')), home = 'salimon-fiction:awakening.s000007'
  const { state } = await universe.byId(home), sectors = sectorsAround(state.position, 12 * 9.4607e15), found = (await Promise.all(sectors.map(universe.systems))).flat()
  // The published cohort is there once, and no fictional system lies on top of it.
  assert.equal(found.filter(({ id }) => id === home).length, 1)
  const made = found.filter(({ id }) => id.startsWith('salimon-fiction:mw1.')), cohort = found.filter(({ id }) => id.includes('awakening'))
  assert.ok(made.length > 5 && made.every(({ position }) => cohort.every(other => distanceBetween(position, other.position) > 0.1 * 9.4607e15)))
  const { id: systemId } = made[0], system = await universe.system(systemId), last = system.at(-1)
  assert.deepEqual(await universe.byId(last.id), last)
  assert.equal(await universe.byId(systemId + '.p99'), null)
  assert.equal(await universe.byId('salimon-fiction:mw1.3513_0_0.s0999'), null)

  const layer = await publisher.stageLayer(await universe.materialized('made-v1', [systemId]))
  await publisher.publish({ ...v2, id: 'universe-v3', layers: [...v2.layers, layer] })
  const next = await openUniverse(db, await publisher.activate('universe-v3', 'universe-v2'))
  assert.deepEqual(await next.release.system(systemId), system)
  assert.deepEqual([await next.system(systemId), await next.unchanged(last.id), await next.unchanged(home)], [system, true, null])
  assert.deepEqual((await Promise.all(sectors.map(next.systems))).flat(), found)
  // Neither another recipe nor none can take its place.
  for (const other of [null, fictionRecipe({ ...recipe.definition, seed: '2' })]) await assert.rejects(publisher.publish({ ...v2, id: 'universe-v4', recipe: other }), /must keep the published recipe/)
  await assert.rejects(publisher.publish({ ...v2, id: 'universe-v4' }), /must keep the published body/)
})

test('prepared regions share their bodies, and a prepared planet waits without touching the game', async t => {
  const { db, publisher } = await database(t)
  await applyNeighborhoodIndexes(db)
  await publishBaseline(db)
  const { manifest } = await db.collection('universe_releases').findOne({ _id: 'universe-v1' })
  await publisher.publish({ ...manifest, id: 'universe-v2', recipe: fictionRecipe(fictionDefinition(manifest.layers)) })
  const resolver = universeResolver(await openUniverse(db, await publisher.activate('universe-v2', 'universe-v1'))), store = neighborhoodStore(db), target = { bodies: 1200, radiusLy: 10, mostLy: 20 }
  const outside = async () => (await db.listCollections().toArray()).map(({ name }) => name).filter(name => !name.startsWith('universe_'))
  const first = await store.prepareStartingWorld(resolver, candidates[1], { target }), again = await store.prepareStartingWorld(resolver, candidates[1], { target })
  assert.deepEqual(again, first)
  assert.deepEqual(await outside(), [])
  const { neighborhood, records } = await store.openNeighborhood(first.neighborhood), planet = records.find(({ id }) => id === candidates[1])
  assert.deepEqual([records.length, planet, planet.orbit.basis, planet.documents.length, planet.rotation], [1200, first.record, 'authored', 3, undefined])
  assert.deepEqual([...await store.known([candidates[0], candidates[1]])], [candidates[1]])

  // The test flight of this planet does not end on the ground, so nobody can begin there.
  const never = 'salimon-fiction:mw1.3513_2_6.s0000.p01'
  await assert.rejects(store.prepareStartingWorld(resolver, never, { target }), /does not land again/)
  assert.deepEqual([[...await store.known([never])], await db.collection('universe_starting_worlds').countDocuments()], [[never], 1])

  // A region around a neighbour has most of the same bodies, and stores only the others.
  const other = (await resolver.systemsNear((await resolver.motion(planet.systemId)).galactic(REFERENCE_EPOCH).position, 1e17, REFERENCE_EPOCH)).systems[1].id, count = () => db.collection('universe_bodies').countDocuments(), before = await count()
  const second = await resolveNeighborhood(resolver, other + '.a', target), known = new Set(neighborhood.bodies.map(([, digest]) => digest)), fresh = second.neighborhood.bodies.filter(([, digest]) => !known.has(digest)).length
  await store.saveNeighborhood(second)
  assert.equal(await count(), before + fresh)
  assert.ok(fresh < 900)

  const [id, digest] = neighborhood.bodies[700]
  await db.collection('universe_bodies').updateOne({ _id: digest }, { $set: { 'record.quantities.massKg.value': 1 } })
  await assert.rejects(store.openNeighborhood(first.neighborhood), new RegExp('missing or changed: ' + id.replaceAll('.', '\\.')))
  await db.collection('universe_bodies').deleteOne({ _id: digest })
  await assert.rejects(store.openNeighborhood(first.neighborhood), /missing or changed/)
  await assert.rejects(store.prepareStartingWorld(resolver, candidates[1].replace('.p02', '.p01'), { target }), /cannot have a starting zone/)
})
