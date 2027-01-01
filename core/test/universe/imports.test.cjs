const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { gunzipSync } = require('node:zlib')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')
const { publishBaseline } = require('../../dist/universe/baseline')
const { openUniverse } = require('../../dist/universe/universe')
const { activeRelease, applyUniverseIndexes, openRelease, universePublisher } = require('../../dist/universe/store')
const { requestSource } = require('../../dist/universe/imports/fetch')
const { gaiaAdapter, realSystemId } = require('../../dist/universe/imports/gaia')
const { exoplanetAdapter } = require('../../dist/universe/imports/exoplanets')
const { horizonsAdapter } = require('../../dist/universe/imports/horizons')
const { applyImportIndexes, universeImports } = require('../../dist/universe/imports/jobs')

const real = readFileSync(join(__dirname, 'fixtures/gaia-dr3.csv'), 'utf8').trim().split('\n')
/** The Gaia adapter with three rows on a page instead of a thousand. */
const adapter = { ...gaiaAdapter, minimumIntervalMs: 2000,
  request(parameters, cursor) { const { url, body } = gaiaAdapter.request(parameters, cursor); return { url, body: body.replace('TOP+1000', 'TOP+3') } },
  read(text, cursor) { const page = gaiaAdapter.read(text, cursor); return cursor === 'count' || page.rows < 3 ? page : { ...page, next: text.trim().split('\n').at(-1).split(',')[0] } } }

/** An archive that answers the real queries from the rows of the fixture. */
function archive() {
  const source = { requests: [], failures: [], count: real.length - 1,
    async send(url, { body, signal }) {
      const query = new URLSearchParams(body).get('QUERY')
      source.requests.push({ url: String(url), query })
      const failure = source.failures.shift()
      if (failure) return failure(signal)
      if (query.includes('COUNT')) return new Response(`n\n${source.count}\n`)
      const after = BigInt(/source_id > (\d+) /.exec(query)[1])
      return new Response([real[0], ...real.slice(1).filter(line => BigInt(line.split(',')[0]) > after).slice(0, 3)].join('\n') + '\n')
    } }
  return source
}
async function setting(t) {
  const client = await new MongoClient(localAuthMongoUri(), { serverSelectionTimeoutMS: 3000 }).connect(), db = client.db('salimon_imports_' + randomUUID().replaceAll('-', '').slice(0, 16))
  t.after(async () => { await db.dropDatabase(); await client.close() })
  await requireLocalReplicaPrimary(client)
  await applyUniverseIndexes(db)
  await applyImportIndexes(db)
  const source = archive(), clock = { at: Date.parse('2027-01-02T00:00:00Z') }, { signal } = new AbortController()
  const open = more => universeImports(db, [adapter], { send: source.send, now: () => new Date(clock.at), wait: async ms => { clock.at += ms }, random: () => 0.5, ...more })
  return { db, source, clock, signal, open, imports: open() }
}
const parameters = { minimumParallaxMas: 20 }, pages = Math.floor((real.length - 1) / 3) + 1

test('an import becomes a complete layer with its requests and bytes, and activates nothing', async t => {
  const { db, source, clock, signal, imports } = await setting(t), before = await publishBaseline(db), start = clock.at
  await imports.request('near-v1', adapter.id, parameters)
  const job = await imports.finish('near-v1', signal)
  assert.deepEqual([job.status, job.rows, job.expected, job.pages.length], ['staged', real.length - 1, real.length - 1, pages + 1])
  assert.deepEqual([job.result.unplaced, job.result.quarantined, job.result.records], [7, 0, (real.length - 1 - 7) * 2])
  // One request every two seconds.
  assert.equal(clock.at - start, pages * 2000)
  assert.ok(source.requests.every(({ url }) => url === 'https://gea.esac.esa.int/tap-server/tap/sync'))
  assert.equal(await db.collection('universe_quarantine').countDocuments({ job: 'near-v1' }), 7)
  const stored = await db.collection('universe_layers').findOne({ _id: 'near-v1' }), [origin] = stored.manifest.sources
  assert.equal(origin.artifacts.length, job.pages.length)
  assert.match(origin.attribution, /Gaia/)
  assert.equal(origin.use, 'unreviewed')
  assert.match(origin.query, /gaiadr3\.gaia_source/)
  assert.equal(stored.digest, job.result.digest)
  // Nothing that plays changed, and asking again does nothing.
  assert.deepEqual(await activeRelease(db), before)
  const requests = source.requests.length
  await imports.request('near-v1', adapter.id, parameters)
  assert.equal(await imports.work(signal), null)
  assert.equal(source.requests.length, requests)
  await assert.rejects(imports.request('near-v1', adapter.id, { minimumParallaxMas: 30 }), /Another import/)
  // A person decides to use it, next to the published worlds.
  const publisher = universePublisher(db), { manifest } = await db.collection('universe_releases').findOne({ _id: 'universe-v1' })
  await publisher.publish({ ...manifest, id: 'universe-v2', layers: [...manifest.layers, { id: job.result.layer, digest: job.result.digest }] })
  const universe = await openRelease(db, await publisher.activate('universe-v2', 'universe-v1')), alias = { source: 'gaia', release: 'dr3', id: '4472832130942575872' }
  assert.equal((await universe.byAlias(alias)).systemId, realSystemId(alias))
})

test('a stopped import goes on at its page and gives the same layer', async t => {
  const whole = await setting(t), cut = await setting(t)
  for (const { imports } of [whole, cut]) await imports.request('near-v1', adapter.id, parameters)
  const { result } = await whole.imports.finish('near-v1', whole.signal), stop = new AbortController()
  let sent = 0
  const stopped = cut.open({ send: async (...request) => {
    if (++sent === 4) { stop.abort(); throw stop.signal.reason }
    return cut.source.send(...request)
  } })
  await assert.rejects(stopped.work(stop.signal))
  const paused = await cut.imports.status('near-v1')
  assert.deepEqual([paused.status, paused.pages.length, paused.attempts, paused.lease], ['waiting', 3, 0, null])
  // A process that died holds its job until its lease ends. Then another one takes it, and the first one can write no more.
  await cut.db.collection('universe_import_jobs').updateOne({ _id: 'near-v1' }, { $set: { lease: { token: 'dead', until: new Date(cut.clock.at + 60_000) } } })
  assert.equal(await cut.imports.work(cut.signal), null)
  cut.clock.at += 60_000
  const [first, second] = await Promise.all([cut.open().work(cut.signal), cut.open().work(cut.signal)]), job = first ?? second
  assert.ok(!first || !second)
  assert.equal(job.status, 'staged')
  assert.equal(job.result.records, result.records)
  assert.deepEqual(job.pages.map(({ artifact }) => artifact), (await whole.imports.status('near-v1')).pages.map(({ artifact }) => artifact))
  // No page was asked for twice.
  assert.equal(new Set(cut.source.requests.map(({ query }) => query)).size, cut.source.requests.length)
})

test('outages, limits and broken answers pause or end an import and never touch the active universe', async t => {
  const { db, source, clock, signal, imports } = await setting(t), before = await publishBaseline(db)
  await imports.request('near-v1', adapter.id, parameters)
  const answer = (status, headers) => () => new Response('no', { status, headers })
  for (const [failure, category, least] of [[() => { throw new TypeError('fetch failed', { cause: Object.assign(Error(), { code: 'ECONNREFUSED' }) }) }, 'network', 5_000], [answer(503), 'unavailable', 10_000],
    [answer(429, { 'retry-after': '900' }), 'rate_limited', 900_000], [() => new Response('<html>Maintenance</html>'), 'malformed', 40_000]]) {
    source.failures = [failure]
    const at = clock.at, job = await imports.work(signal)
    assert.deepEqual([job.status, job.lastFailure, job.pages.length], [category === 'malformed' ? 'failed' : 'waiting', category, 0])
    if (category !== 'malformed') assert.ok(job.nextAttemptAt - at >= least, category)
    assert.equal(await imports.work(signal), null)
    clock.at = Math.max(at, job.nextAttemptAt.getTime())
  }
  const universe = await openRelease(db, await activeRelease(db))
  assert.ok(await universe.byId('salimon-fiction:awakening.s000007.p00'))
  // An operator lets it go on. A rejected query is final at once.
  await imports.retry('near-v1')
  source.failures = [answer(400)]
  assert.deepEqual([(await imports.work(signal)).status, (await imports.status('near-v1')).lastFailure], ['failed', 'refused'])
  await imports.retry('near-v1')
  assert.equal((await imports.finish('near-v1', signal)).status, 'staged')
  // Rows that are missing at the end are no complete import.
  source.count += 1
  await imports.request('short-v1', adapter.id, parameters)
  const short = await imports.finish('short-v1', signal)
  assert.deepEqual([short.status, short.lastFailure, short.result], ['failed', 'incomplete', null])
  assert.equal(await db.collection('universe_layers').countDocuments({ _id: 'short-v1' }), 0)
  await imports.cancel('short-v1')
  assert.equal(await imports.work(signal), null)
  assert.deepEqual(await activeRelease(db), before)
})

test('planets join their imported star, and published bodies stay while newer science is only proposed', async t => {
  const { db, clock, signal } = await setting(t), publisher = universePublisher(db), fixture = name => readFileSync(join(__dirname, 'fixtures', name), 'utf8')
  const change = { planets: text => text, count: 10 }
  const send = async (url, { body }) => {
    const at = new URL(url)
    if (at.host === 'gea.esac.esa.int') return new URLSearchParams(body).get('QUERY').includes('COUNT') ? new Response(`n\n${real.length - 1}\n`) : new Response(real.join('\n'))
    if (at.host === 'exoplanetarchive.ipac.caltech.edu') return new Response(at.searchParams.get('query').includes('count(*)') ? `n\n${change.count}\n` : change.planets(fixture('exoplanets-ps.csv')))
    return new Response(fixture(`horizons/${at.searchParams.get('COMMAND').slice(1, -1)}.json`))
  }
  const imports = universeImports(db, [gaiaAdapter, exoplanetAdapter, horizonsAdapter], { send, now: () => new Date(clock.at), wait: async ms => { clock.at += ms } })
  await publishBaseline(db)
  let release = 'universe-v1'
  const run = async (name, ...request) => { await imports.request(name, ...request); const job = await imports.finish(name, signal); assert.equal(job.status, 'staged', String(job.lastFailure)); return job.result }
  const use = async (next, results) => {
    const { manifest } = await db.collection('universe_releases').findOne({ _id: release })
    await publisher.publish({ ...manifest, id: next, layers: [...manifest.layers, ...results.map(({ layer: id, digest }) => ({ id, digest }))] })
    const active = await publisher.activate(next, release)
    release = next
    return openRelease(db, active)
  }
  const sky = { maximumDistancePc: 20 }, days = { start: '2000-01-01', stop: '2000-01-02', bodies: ['10', '399', '301'], stepHours: 12 }
  // Without its star in the catalog a planet has no place.
  assert.deepEqual(await run('planets-v0', exoplanetAdapter.id, sky), { layer: null, digest: null, records: 0, kept: 0, proposals: 0, unplaced: 10, quarantined: 0 })
  await use('universe-v2', [await run('stars-v1', gaiaAdapter.id, parameters)])
  const universe = await use('universe-v3', [await run('planets-v1', exoplanetAdapter.id, sky), await run('sol-v1', horizonsAdapter.id, days)])
  const system = await universe.system(realSystemId({ source: 'gaia', release: 'dr3', id: '5853498713190525696' }))
  assert.deepEqual(system.map(({ name, kind }) => name ?? kind).sort(), ['Proxima Cen b', 'Proxima Cen d', 'star', 'system'])
  const [motion] = universe.ephemerides('salimon-real:sol.b399'), bytes = gunzipSync((await db.collection('universe_artifacts').findOne({ _id: motion.digest })).gzip.buffer)
  assert.equal(JSON.parse(bytes).body, 'salimon-real:sol.b399')
  const sol = await (await openUniverse(db, await activeRelease(db))).motion('salimon-real:sol'), noon = { day: 10_957, nanos: 432e11, scale: 'tt' }
  assert.ok(Math.abs(Math.hypot(...sol.between('salimon-real:sol.b399', 'salimon-real:sol.b10', noon).positionM) / 1.471e11 - 1) < 1e-3)
  const { manifest } = await db.collection('universe_layers').findOne({ _id: 'planets-v1' })
  assert.ok(manifest.sources.some(({ attribution }) => attribution.startsWith('Basant et al. 2025')))

  // The same answers again add nothing. Another mass of a known planet is a proposal, and its layer does not hold it.
  assert.deepEqual(await run('sol-v2', horizonsAdapter.id, days), { layer: null, digest: null, records: 0, kept: 4, proposals: 0, unplaced: 0, quarantined: 0 })
  change.planets = text => text.replace('0.00094076', '0.00100000')
  const again = await run('planets-v2', exoplanetAdapter.id, sky)
  assert.deepEqual([again.layer, again.kept, again.proposals], [null, 6, 1])
  assert.equal((await db.collection('universe_quarantine').findOne({ job: 'planets-v2', outcome: 'proposal' })).reason, 'changed:minimumMassKg')
  // No release can drop or change them either.
  const { manifest: before } = await db.collection('universe_releases').findOne({ _id: release })
  await assert.rejects(publisher.publish({ ...before, id: 'universe-v4', layers: before.layers.filter(({ id }) => id !== 'planets-v1') }), /must keep the published body/)
})

test('a request stays within its host, time and size', async () => {
  const { signal } = new AbortController(), ask = (url, send, limits = { timeoutMs: 30, maximumBytes: 10 }) => requestSource({ url }, ['gea.esac.esa.int'], signal, limits, send)
  const url = 'https://gea.esac.esa.int/x', never = () => { throw Error('sent') }
  for (const other of ['http://gea.esac.esa.int/', 'https://example.com/', 'https://gea.esac.esa.int:444/', 'https://a:b@gea.esac.esa.int/']) await assert.rejects(ask(other, never), { category: 'refused' })
  await assert.rejects(ask(url, async () => new Response('x'.repeat(11))), { category: 'too_large' })
  await assert.rejects(ask(url, (_url, { signal }) => new Promise((_, reject) => { const alive = setTimeout(() => undefined, 1000); signal.addEventListener('abort', () => { clearTimeout(alive); reject(signal.reason) }) })), { category: 'timeout' })
  await assert.rejects(ask(url, async (_url, { redirect }) => { assert.equal(redirect, 'error'); return new Response(null, { status: 404 }) }), { category: 'refused' })
  assert.equal(String(await ask(url, async () => new Response('0123456789'))), '0123456789')
})

test('only the import command can reach a source', () => {
  const root = join(__dirname, '../../src'), files = readdirSync(root, { recursive: true }).filter(name => name.endsWith('.ts') && !name.startsWith('universe/imports'))
  for (const name of files) assert.doesNotMatch(readFileSync(join(root, name), 'utf8'), /imports\/(?:fetch|command|gaia|exoplanets|horizons)'/, name)
})
