const assert = require('node:assert/strict')
const { test } = require('node:test')
const { universeReader } = require('../../dist/admin/universe')
const { permissionsOf } = require('../../dist/admin/permissions')
const { migrateUniverse } = require('../../dist/universe/baseline')
const { fictionDefinition, fictionRecipe } = require('../../dist/universe/fiction')
const { starterPreparer } = require('../../dist/universe/preparer')
const { universePublisher } = require('../../dist/universe/store')
const { adminCore } = require('./fixture.cjs')

const star = 'salimon-fiction:awakening.s000007.star', system = 'salimon-fiction:awakening.s000007', planet = system + '.p00'
const lists = ['imports', 'quarantine', 'planets', 'preparations', 'bodies']

/** The universe as `migrate:universe` leaves it, with all indexes. */
async function universe(t, options) {
  const core = await adminCore(t, options), { page } = await core.member('ada', 'viewer')
  await migrateUniverse({ mongodbUri: core.config.mongodbUri, mongodbDatabase: core.config.mongodbDatabase })
  await core.repository.applyIndexes()
  return { ...core, page, get: async (path = '') => (await page.get('universe' + path)).body, fresh: () => core.pass(11_000) }
}
const job = (number, values) => ({ _id: 'job-' + String(number).padStart(4, '0'), provider: 'esa-gaia', adapter: 'gaia-dr3-stars-v1', query: { secret: 'https://provider.example.test/?token=secret' }, base: { release: 'universe-v1', digest: 'd' }, status: 'waiting', cursor: 'secret', rows: 10, bytes: 2000, attempts: 0,
  nextAttemptAt: new Date(1000), lastFailure: null, lease: { owner: 'secret', until: new Date() }, result: null, createdAt: new Date(0), updatedAt: new Date(number), ...values })

test('the summary has what is stored, where it came from, and no number for what the recipe describes', { timeout: 60_000 }, async t => {
  const { get, db, fresh, page, browser } = await universe(t)
  const { release, coverage, imports, pool, starts } = await get()
  assert.deepEqual([release.source, release.value.id, release.value.sequence, release.value.recipe, typeof release.observedAt], ['durable', 'universe-v1', 1, null, 'string'])
  const stored = await db.collection('universe_records').find().toArray(), number = (of, name) => stored.filter(record => of(record) === name).length
  assert.ok(stored.length > 5)
  for (const [name, { count, more }] of Object.entries(coverage.value.byBasis)) assert.deepEqual([count, more], [number(({ record }) => record.basis, name), false], name)
  for (const [name, { count }] of Object.entries(coverage.value.byKind)) assert.equal(count, number(({ kind }) => kind, name), name)
  assert.deepEqual([coverage.value.describedByRecipe, coverage.value.preparedRegions], [false, { count: 0, more: false }])
  assert.ok(release.value.layers.every(({ digest, records, sources }) => digest && records > 0 && Array.isArray(sources)))
  // No import ever ran and nobody prepares planets. That is known, and it is not the same as a failure.
  assert.ok(imports.value.sources.length >= 3 && imports.value.sources.every(({ lastStatus, lastSuccessAt }) => lastStatus === null && lastSuccessAt === null))
  assert.deepEqual([pool.value.open, pool.value.preparer, pool.value.preparationMs, starts], [{ ready: 0, claimed: 0, invalid: 0, target: null }, null, null, { state: 'unavailable' }])

  // With a recipe there are many more bodies, and still no number for them.
  const { manifest } = await db.collection('universe_releases').findOne({ _id: 'universe-v1' }), publisher = universePublisher(db)
  await publisher.publish({ ...manifest, id: 'universe-v2', recipe: fictionRecipe(fictionDefinition(manifest.layers)) })
  await publisher.activate('universe-v2', 'universe-v1')
  assert.equal((await get()).release.value.id, 'universe-v1')
  fresh()
  const later = await get()
  assert.deepEqual([later.release.value.id, later.release.value.sequence, later.coverage.value.describedByRecipe, later.coverage.value.byBasis], ['universe-v2', 2, true, coverage.value.byBasis])
  assert.ok(later.release.value.recipe.digest)

  assert.equal((await page.get('universe?days=7')).status, 400)
  for (const path of ['', ...lists.map(name => '/' + name), '/bodies/' + star]) {
    assert.equal((await browser().request('GET', '/admin/universe' + path)).status, 401, path)
    assert.equal((await browser({ authorization: 'Bearer player' }).request('GET', '/admin/universe' + path)).status, 401, path)
    assert.equal((await page.request('POST', '/admin/universe' + path, {})).status, 404, path)
  }
})

test('imports tell their state, their last failure and when they go on, and nothing of the provider', { timeout: 60_000 }, async t => {
  const { get, db, page } = await universe(t)
  await db.collection('universe_import_jobs').insertMany([job(1, { status: 'staged', result: { layer: 'real-1', digest: 'd', records: 8, kept: 1, proposals: 2, unplaced: 1, quarantined: 1 } }), job(2, { lastFailure: 'rate_limited', attempts: 3 }), job(3, { adapter: 'nasa-exoplanets-ps-v1', provider: 'nasa-exoplanet-archive', status: 'failed', lastFailure: 'malformed' })])
  await db.collection('universe_quarantine').insertMany(Array.from({ length: 7 }, (_, number) => ({ _id: 'q' + number, job: 'job-0001', id: 'body-' + number, outcome: number < 5 ? 'quarantined' : 'unplaced', reason: number ? 'duplicate' : '<script>', record: { secret: true } })))
  const { imports } = await get(), gaia = imports.value.sources.find(({ id }) => id === 'gaia-dr3-stars-v1')
  assert.deepEqual(Object.values(imports.value.jobs).map(({ count }) => count), [1, 1, 1, 0])
  assert.deepEqual(gaia && [gaia.lastStatus, gaia.lastFailure, gaia.lastSuccessAt, gaia.nextAttemptAt], ['waiting', 'rate_limited', new Date(1).toISOString(), new Date(1000).toISOString()])
  const jobs = await get('/imports')
  assert.deepEqual(jobs.items.map(({ id, status, nextAttemptAt }) => [id, status, !!nextAttemptAt]), [['job-0001', 'staged', false], ['job-0002', 'waiting', true], ['job-0003', 'failed', false]])
  assert.deepEqual(jobs.items[0].result, { layer: 'real-1', records: 8, kept: 1, proposals: 2, unplaced: 1, quarantined: 1 })
  assert.doesNotMatch(JSON.stringify([imports, jobs]), /secret|token|lease|cursor":"s/)
  assert.deepEqual((await get('/imports?status=failed&source=nasa-exoplanets-ps-v1')).items.map(({ id }) => id), ['job-0003'])

  const seen = []
  for (let cursor; ;) {
    const body = await get('/quarantine?limit=2&job=job-0001&outcome=quarantined' + (cursor ? '&cursor=' + cursor : ''))
    seen.push(...body.items)
    if (!(cursor = body.nextCursor)) break
  }
  assert.deepEqual([seen.map(({ id }) => id), seen[0].reason, seen[1].reason], [['q0', 'q1', 'q2', 'q3', 'q4'], 'other', 'duplicate'])
  assert.doesNotMatch(JSON.stringify(seen), /secret|script/)
  const { nextCursor } = await get('/quarantine?limit=1')
  for (const path of ['imports?status=done', 'imports?source=other', 'imports?adapter=gaia-stars', 'quarantine?outcome=x', 'quarantine?limit=101', 'imports?cursor=' + nextCursor, 'bodies?kind=galaxy', 'bodies?id=s', 'preparations?state=x', 'planets?sort=-id']) assert.equal((await page.get('universe/' + path)).status, 400, path)
})

test('bodies are those of the active release, page by page and without their seeds', { timeout: 60_000 }, async t => {
  const { get, db, page } = await universe(t), all = await db.collection('universe_records').find().sort({ id: 1 }).toArray(), ids = []
  await db.collection('universe_records').insertOne({ ...all[0], _id: 'draft', id: 'salimon-fiction:aaa', layer: 'draft' })
  for (let cursor; ;) {
    const body = await get('/bodies?limit=3' + (cursor ? '&cursor=' + cursor : ''))
    ids.push(...body.items.map(({ id }) => id))
    if (!(cursor = body.nextCursor)) break
  }
  assert.deepEqual(ids, all.map(({ id }) => id))
  assert.deepEqual((await get('/bodies?kind=planet&system=' + system)).items.map(({ id }) => id), all.filter(({ kind, systemId }) => kind === 'planet' && systemId === system).map(({ id }) => id))
  assert.deepEqual((await get('/bodies?id=' + star)).items.map(({ id, kind }) => [id, kind]), [[star, 'star']])
  const body = await get('/bodies/' + planet), record = all.find(({ id }) => id === planet).record
  assert.deepEqual([body.id, body.parentId, body.basis, body.quantities.length, body.documents.length], [planet, star, record.basis, Object.keys(record.quantities).length, record.documents.length])
  assert.ok(Object.keys(record.seeds).length > 0 && !('seeds' in body) && !Object.values(record.seeds).some(seed => JSON.stringify(body).includes(seed)))
  for (const id of ['salimon-fiction:aaa', 'salimon-fiction:awakening.r1', 'nothing']) assert.equal((await page.get('universe/bodies/' + id)).status, 404, id)
  // A record that does not fit its digest is not shown as a fact.
  await db.collection('universe_records').updateOne({ id: planet }, { $set: { 'record.name': 'Changed' } })
  assert.equal((await page.get('universe/bodies/' + planet)).status, 503)
})

test('a prepared planet and the pool have their real numbers, and a preparer that is gone is not called running', { timeout: 90_000 }, async t => {
  const { get, db, fresh, page } = await universe(t), { manifest } = await db.collection('universe_releases').findOne({ _id: 'universe-v1' }), publisher = universePublisher(db)
  await publisher.publish({ ...manifest, id: 'universe-v2', recipe: fictionRecipe(fictionDefinition(manifest.layers)) })
  await publisher.activate('universe-v2', 'universe-v1')
  const preparer = starterPreparer(db, { prepared: 1, concurrent: 1, region: { bodies: 60, radiusLy: 4, mostLy: 20 } }), stop = new AbortController(), running = preparer.run(stop.signal)
  for (;;) {
    const record = await db.collection('universe_starter_preparer').findOne({ _id: 'preparer' })
    if (record?.status === 'full') break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  const { pool } = await get(), { prepared, preparations, preparationMs, preparer: working } = pool.value
  assert.deepEqual([prepared, preparations.ready, preparationMs.count, working.running, working.status], [{ ready: 1, claimed: 0, invalid: 0, target: 1 }, 1, 1, true, 'full'])
  assert.ok(preparationMs.median > 0 && working.lastReadyAt && working.cache.sectors.misses > 0)
  assert.deepEqual((await page.get('dashboard')).body.startPool.value, { ready: 0, target: null, prepared: 1, preparing: true })
  const { items: [world] } = await get('/planets'), { items: [done] } = await get('/preparations?state=ready')
  assert.deepEqual([world.place, world.ready, world.release, done.id, done.durationMs > 0], ['prepared', 1, 'universe-v2', world.bodyId, true])
  assert.ok(world.region.bodies >= 60 && world.region.bodies === Object.values(world.region.bases).reduce((sum, count) => sum + count, 0))
  // The process dies: its lease ends, and its last words are not its state.
  await db.collection('universe_starter_preparer').updateOne({ _id: 'preparer' }, { $set: { expiresAt: new Date(0) } })
  fresh()
  const { value } = (await get()).pool
  assert.deepEqual([value.preparer.running, value.preparer.status], [false, 'lost'])
  stop.abort()
  await running.catch(() => undefined)
})

test('each source fails alone, and a member sees only what is allowed', { timeout: 60_000 }, async t => {
  const metrics = { begun: 3, withoutPlace: 1, recent: 3, p50Ms: 12, p95Ms: 20, p99Ms: 20 }
  const core = await universe(t), { db } = core, without = (...names) => ({ collection: name => { if (names.includes(name)) throw Error('secret'); return db.collection(name) } })
  const read = (records, permissions = permissionsOf('viewer'), starts = () => metrics) => universeReader(records, () => starts).summary({}, permissions)
  const all = await read(without('universe_import_jobs'))
  assert.deepEqual([all.imports, all.release.state, all.coverage.state, all.pool.state], [{ state: 'unavailable' }, 'known', 'known', 'known'])
  assert.deepEqual([all.starts.source, all.starts.value], ['live', metrics])
  assert.equal((await read(db, ['world.read'])).starts, null)
  assert.ok(Object.values(await read(without('universe_heads', 'universe_import_jobs', 'universe_starter_places'), ['world.read'])).every(figure => figure === null || figure.state === 'unavailable'))
  // A release that points to a missing one is a fault, not an empty universe.
  await db.collection('universe_heads').updateOne({ _id: 'active' }, { $set: { digest: 'other' } })
  assert.deepEqual((await read(db)).release, { state: 'unavailable' })
  assert.equal((await core.page.get('universe/bodies')).status, 503)
  // A database from before the universe has none, and that is an answer.
  await db.collection('universe_heads').deleteMany({})
  assert.equal((await read(db)).release.value, null)
})

test('no look reads a whole collection, and many looks read once', { timeout: 60_000 }, async t => {
  const { page, db, get } = await universe(t)
  await db.collection('universe_import_jobs').insertMany(Array.from({ length: 400 }, (_, number) => job(number, { status: number % 9 ? 'staged' : 'waiting' })))
  await db.collection('universe_quarantine').insertMany(Array.from({ length: 2000 }, (_, number) => ({ _id: 'q' + String(number).padStart(5, '0'), job: 'job-0001', id: 'body', outcome: number % 2 ? 'unplaced' : 'proposal', reason: 'duplicate' })))
  await db.collection('universe_starter_preparations').insertMany(Array.from({ length: 500 }, (_, number) => ({ _id: 'p' + number, state: number % 2 ? 'ready' : 'failed', nextAttemptAt: new Date(number), durationMs: number })))
  const profile = async work => {
    const since = new Date()
    await db.command({ profile: 2 })
    await work()
    await db.command({ profile: 0 })
    return (await db.collection('system.profile').find({ ts: { $gte: since }, ns: /\.universe_/, op: { $in: ['query', 'command'] } }).toArray()).filter(({ planSummary }) => planSummary)
  }
  const once = await profile(async () => {
    const answers = await Promise.all(Array.from({ length: 8 }, () => get()))
    assert.equal(new Set(answers.map(({ imports, pool }) => JSON.stringify([imports, pool]))).size, 1)
  })
  assert.ok(once.length > 10 && once.length < 60, 'Queries: ' + once.length)
  const rows = await profile(async () => {
    for (const path of ['imports?status=staged', 'imports?source=gaia-dr3-stars-v1', 'quarantine?outcome=unplaced', 'quarantine?job=job-0001', 'preparations?state=failed', 'bodies?kind=star', 'bodies?system=' + system, 'bodies?id=salimon', 'planets', 'bodies/' + star]) assert.equal((await page.get(`universe/${path}${path.includes('/') ? '' : (path.includes('?') ? '&' : '?') + 'limit=10'}`)).status, 200, path)
  })
  for (const { planSummary, ns } of [...once, ...rows]) assert.ok(!/COLLSCAN/.test(planSummary), ns + ' ' + planSummary)
  for (const { docsExamined = 0, ns } of rows) assert.ok(docsExamined <= 30, ns + ' ' + docsExamined)
})
