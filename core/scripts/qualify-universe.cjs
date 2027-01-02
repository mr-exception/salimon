/** The whole way of the universe catalog on the compiled Core with a real MongoDB: observed stars come in through an outage, prepared planets with their regions, new runs at the same time, kill -9,
 * no start left, the next planet opened, and back to the earlier release. It stops at the first rule that does not hold and prints what it measured, one JSON line for each step.
 * The sources are recorded answers. Run it on an idle machine: npm run build && npm run qualify:universe */
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { availableParallelism, cpus } = require('node:os')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { settings, transport, until } = require('../test/online/fixture.cjs')
const { begin, deployment } = require('../test/online/readiness-fixture.cjs')
const { checkRestored } = require('../dist/backup-check')
const { migrateUniverse } = require('../dist/universe/baseline')
const { canonicalDigest } = require('../dist/universe/canonical')
const { REFERENCE_EPOCH } = require('../dist/universe/records')
const { gaiaAdapter } = require('../dist/universe/imports/gaia')
const { universeImports } = require('../dist/universe/imports/jobs')
const { openPlanet } = require('../dist/universe/opening')
const { places } = require('../dist/universe/pool')
const { poolCounts, preparations, preparerRecords } = require('../dist/universe/preparer')
const { releaseUniverse } = require('../dist/universe/release-command')
const { epochAfter, universeResolver } = require('../dist/universe/spatial')
const { activeRelease, universePublisher } = require('../dist/universe/store')
const { openUniverse } = require('../dist/universe/universe')
const { approvedWorlds } = require('../dist/world/catalog')
const { addPlanets, databaseWorlds } = require('../dist/world/planet-migration')

const quantiles = values => { const sorted = [...values].sort((a, b) => a - b), at = part => +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))].toFixed(1); return { count: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), most: at(1) } }
const real = readFileSync(join(__dirname, '../test/universe/fixtures/gaia-dr3.csv'), 'utf8').trim().split('\n')
/** The archive as it answered once. It is down for the first requests. */
function archive(failures) {
  return async (_, { body }) => {
    if (failures-- > 0) throw TypeError('fetch failed')
    return new Response(new URLSearchParams(body).get('QUERY').includes('COUNT') ? `n\n${real.length - 1}\n` : real.join('\n') + '\n')
  }
}

async function qualify(t, { prepared = 10, concurrent = 2, burst = 16, aloneMs = 15_000, report = () => undefined } = {}) {
  const regions = approvedWorlds.bundles.map(({ regionId }) => regionId)
  const overrides = { transport: { ...transport, connections: 120, pendingHandshakes: 64, ownerRequestMs: 10_000 }, simulation: { ...settings.simulation, queuedCommands: 256, pendingEffects: 128 } }
  const world = await deployment(t, overrides, { advancing: true }), { db } = world, people = [], everyone = [], waitUntil = (check, what, seconds = 30) => until(check, what, seconds * 100)
  // Not a multiple of the 5 seconds between two checkpoints, or every look would come at the same moment between them.
  world.env.HEALTH_LOG_SECONDS = '7'
  const stop = async core => { core.child.kill('SIGTERM'); await core.exited }
  const resident = core => Object.fromEntries([['rssMb', 'VmRSS'], ['peakRssMb', 'VmHWM']].map(([name, field]) => [name, Math.round(Number(new RegExp(field + ':\\s+(\\d+)').exec(readFileSync(`/proc/${core.child.pid}/status`, 'utf8'))[1]) / 1000)]))
  async function member(name) {
    // Signing in over HTTP has a limit for one address, and all players of this run share one.
    const person = { name, session: { token: await (await world.account(name)).login() } }
    everyone.push(person)
    return person
  }
  const provision = person => person.client.ask({ kind: 'provision' }, 'run-of-' + person.name)

  /** Every run is whole, has one site of its own, and the pool knows exactly these. */
  async function whole() {
    const [runs, ships, pods, sites, claimed] = await Promise.all([db.collection('characters').find().toArray(), db.collection('ship_custody').find().toArray(), db.collection('stasis_pods').find().toArray(), db.collection('starter_site_reservations').find().toArray(), places(db).find({ state: 'claimed' }).toArray()])
    const ids = list => list.map(String).sort(), owned = ids(runs.map(({ ownedShipId }) => ownedShipId))
    assert.deepEqual([ships.length, pods.length, sites.length], [runs.length, runs.length, runs.length])
    for (const other of [ships.map(({ shipId }) => shipId), sites.map(({ shipId }) => shipId), claimed.map(({ claim }) => claim.shipId)]) assert.deepEqual(ids(other), owned)
    assert.deepEqual(ids(claimed.map(({ claim }) => claim.runId)), ids(runs.map(({ _id }) => _id)))
    assert.equal(new Set(claimed.map(({ bodyId, siteId }) => bodyId + '\n' + siteId)).size, runs.length)
    return runs
  }
  /** The walkers keep walking to and fro, near their own sites because nobody can begin where somebody stands, until `done`. How soon Core answers them, how old its checkpoints get and whether it keeps its time. */
  async function observe(core, name, done) {
    const answers = [], began = performance.now(), from = core.output().length
    let over = false
    const walking = Promise.all(people.map(async ({ client }, number) => {
      for (let turn = number; !over; turn++) {
        const at = performance.now()
        assert.equal((await client.ask({ kind: 'move', x: [1, 0, -1, 0][turn % 4], y: 0 })).status, 'accepted')
        answers.push(performance.now() - at)
        await delay(50)
      }
    }))
    try { await done(() => performance.now() - began) } finally { over = true }
    await walking
    const health = core.output().slice(from).split('\n').filter(line => line.includes('"core.health"')).map(line => JSON.parse(line)), seen = health.flatMap(({ simulation }) => simulation.regions), most = name => Math.max(...seen.map(region => region[name]))
    if (seen.length) assert.ok(most('checkpointAgeMs') < 15_000 && !seen.some(({ checkpointFailures }) => checkpointFailures), 'Checkpoints were not kept fresh')
    report({ step: name, seconds: Math.round((performance.now() - began) / 1000), answerMs: quantiles(answers), ...(seen.length && { summaries: health.length, ticksPerSecond: { least: Math.min(...seen.map(({ ticksPerSecond }) => ticksPerSecond)), most: most('ticksPerSecond') }, lagTicks: most('lagTicks'), oldestCheckpointMs: most('checkpointAgeMs'), slowestCheckpointWriteMs: most('checkpointWriteMs') }), ...resident(core) })
  }

  // The four approved planets run, and nobody has a recipe yet. That stops only the preparing.
  let core = await world.start()
  await stop(core)
  assert.equal(await addPlanets(db), 'migrated')
  await migrateUniverse({ mongodbUri: world.mongodbUri, mongodbDatabase: world.mongodbDatabase })
  Object.assign(overrides, { startingRegions: [...regions], starterPool: { open: 10, prepared, concurrent } })
  overrides.simulation.regions = regions.length + 1
  core = await world.start()
  for (const name of ['Walker1', 'Walker2', 'Walker3', 'Walker4']) {
    const person = await member(name)
    person.client = await world.join(person.session)
    Object.assign(person, await begin(person.client))
    people.push(person)
  }
  await observe(core, 'four planets alone', () => delay(aloneMs))
  const ready = async () => (await poolCounts(db)).open.ready === 10
  await waitUntil(ready, 'The pool is not full')

  // The source is down at first. Then everything comes in while the game goes on. Its clock is made up, so that each run gets the same release, recipe and planets.
  const imports = universeImports(db, [gaiaAdapter], { send: archive(3), wait: ms => delay(Math.min(ms, 200)), now: (at => () => new Date(at += 60_000))(Date.parse('2027-01-02T00:00:00Z')) })
  await observe(core, `import through an outage, release, and ${prepared} planets with their regions`, async elapsed => {
    await imports.request('near-v1', gaiaAdapter.id, { minimumParallaxMas: 20 })
    const job = await imports.finish('near-v1', new AbortController().signal), importedMs = elapsed()
    assert.deepEqual([job.status, job.rows, job.result.records > 0], ['staged', real.length - 1, true])
    await releaseUniverse(db, 'complete-v1', ['near-v1'])
    const releasedMs = elapsed()
    await waitUntil(async () => (await poolCounts(db)).prepared.ready === prepared, 'Not enough planets were prepared: ' + core.output().slice(-2000), 400)
    const jobs = await preparations(db).find({ state: 'ready' }).toArray(), cache = (await preparerRecords(db).findOne({ _id: 'preparer' })).cache
    report({ step: 'catalog', release: (await activeRelease(db)).digest.slice(0, 12), importedMs: Math.round(importedMs), releaseMs: Math.round(releasedMs - importedMs), planets: jobs.length, allPlanetsMs: Math.round(elapsed() - releasedMs), perPlanetMs: quantiles(jobs.map(({ durationMs }) => durationMs)), cache })
  })
  const pinned = async () => Object.fromEntries((await db.collection('universe_neighborhoods').find().toArray()).map(({ _id, neighborhood }) => [_id, canonicalDigest('neighborhood', neighborhood)])), before = await pinned()
  for (const { neighborhood } of await db.collection('universe_neighborhoods').find().toArray()) assert.equal(new Set(neighborhood.bodies.map(([id]) => id)).size, 5000)
  // Planets near each other share their bodies instead of storing them twice.
  report({ step: 'bodies', regions: Object.keys(before).length, inRegions: Object.keys(before).length * 5000, stored: await db.collection('universe_bodies').countDocuments() })

  // Many new players at once, each of them also impatient.
  const crowd = []
  for (let left = burst; left > 0; left -= 8) crowd.push(...await Promise.all(Array.from({ length: Math.min(8, left) }, (_, index) => member(`Crowd${left}n${index}`))))
  await Promise.all(crowd.map(async person => { person.client = await world.join(person.session) }))
  const times = [], outcomes = await Promise.all(crowd.map(async person => {
    const at = performance.now(), first = provision(person).then(answer => { times.push(performance.now() - at); return answer }), [one, two] = await Promise.all([first, provision(person)])
    assert.deepEqual(one.result, two.result)
    return one
  })), began = performance.now()
  // More players than starts: whoever was too late got a clear answer, and can ask again.
  assert.ok(outcomes.every(({ status, result }) => status === 'accepted' || status === 'unavailable' && result.kind === 'no-start'), JSON.stringify(outcomes))
  await waitUntil(ready, 'The pool was not filled again')
  const refillMs = performance.now() - began
  for (const person of crowd) person.runId = (await until(async () => { const answer = await provision(person); return answer.status === 'accepted' && answer })).result.runId
  await whole()
  report({ step: 'new runs at once', players: burst, provisionMs: quantiles(times), noStartAtFirst: outcomes.filter(({ status }) => status !== 'accepted').length, refillMs: Math.round(refillMs) })
  for (const { client, runId } of crowd.slice(0, 2)) { assert.equal((await client.ask({ kind: 'enter' })).result.kind, 'admitted'); await client.see(({ self }) => self?.characterId === runId) }
  for (const { client } of crowd) client.ws.close()

  // Core dies while it decides. Everybody repeats the same request and gets one run.
  await waitUntil(ready, 'The pool was not filled again')
  const lost = await Promise.all(Array.from({ length: 6 }, (_, index) => member('Lost' + index))), known = await db.collection('characters').countDocuments()
  await Promise.all(lost.map(async person => { person.client = await world.join(person.session) }))
  for (const person of lost) provision(person).catch(() => undefined)
  await until(async () => await db.collection('characters').countDocuments() > known)
  const killed = performance.now()
  core = await world.relaunch(core, [...people, ...lost], 'SIGKILL', 120)
  // The database's clock did not move either, so the lease of the preparer has to end like that of the game.
  await preparerRecords(db).updateOne({ _id: 'preparer' }, { $set: { expiresAt: new Date(0) } })
  const decided = await db.collection('characters').countDocuments() - known
  for (const person of lost) { const answer = await provision(person); assert.equal(answer.status, 'accepted'); person.runId = answer.result.runId; person.client.ws.close() }
  for (const { client, runId } of people) { assert.equal((await client.ask({ kind: 'enter' })).result.runId, runId); await client.see(({ self }) => self?.characterId === runId) }
  await whole()
  report({ step: 'kill -9 during new runs', decidedBeforeTheKill: decided, backMs: Math.round(performance.now() - killed) })

  // All 64 sites go. The next player gets no start and no half of a run.
  const sites = 64
  while (await db.collection('characters').countDocuments() < sites) {
    await waitUntil(async () => (await poolCounts(db)).open.ready > 0, 'No start is ready')
    await Promise.all(await Promise.all(Array.from({ length: Math.min(4, sites - await db.collection('characters').countDocuments()) }, async () => {
      const person = await member('Filler' + everyone.length + Math.random().toString(36).slice(2, 6))
      person.client = await world.join(person.session)
      return async () => { await until(async () => (await provision(person)).status === 'accepted'); person.client.ws.close() }
    })).then(all => all.map(begin => begin())))
  }
  const late = await member('Late'), count = (await whole()).length
  late.client = await world.join(late.session)
  const refused = await provision(late)
  assert.deepEqual([refused.status, refused.result.kind, count, await db.collection('characters').countDocuments()], ['unavailable', 'no-start', sites, sites])

  // The owner opens a prepared planet, and the same request works.
  const next = await places(db).findOne({ place: 'prepared', state: 'ready' }, { sort: { readyAt: 1 } }), others = (await places(db).find({ place: 'prepared' }).toArray()).filter(({ bodyId }) => bodyId !== next.bodyId)
  await stop(core)
  const opening = performance.now()
  assert.equal(await openPlanet(db, next.regionId), 'migrated')
  const openedMs = performance.now() - opening
  overrides.startingRegions.push(next.regionId)
  core = await world.start()
  for (const person of [...people, late]) person.client = await world.join(person.session)
  const begun = await provision(late)
  assert.equal(begun.status, 'accepted')
  assert.equal((await late.client.ask({ kind: 'enter' })).result.frame.regionId, next.regionId)
  await late.client.see(({ self }) => self?.characterId === begun.result.runId)
  for (const { client, runId } of people) { assert.equal((await client.ask({ kind: 'enter' })).result.runId, runId); await client.see(({ self }) => self?.characterId === runId) }
  await whole()
  report({ step: 'no start left, then a planet is opened', runs: sites, openMs: Math.round(openedMs) })

  // Nobody hears of a planet that is only prepared, and nobody gets a place of the catalog.
  const heard = JSON.stringify(everyone.flatMap(({ client }) => client?.messages ?? []))
  for (const { bodyId, regionId } of others) assert.ok(!heard.includes(bodyId) && !heard.includes(regionId))
  assert.ok(!heard.includes('salimon-real:') && !heard.includes('complete-v1') && !people.some(({ client }) => JSON.stringify(client.messages).includes(next.bodyId)))

  // Everything moves, and a small memory gives the same answer as a large one.
  const active = await activeRelease(db), universe = await openUniverse(db, active), small = universeResolver(universe, { records: 300, sectors: 30, loads: 2, sectorsPerQuery: 4000, systemsPerQuery: 2000 }), large = universeResolver(universe)
  const center = (await large.motion(universe.systemOf(next.bodyId))).galactic(REFERENCE_EPOCH).position, near = (resolver, years) => resolver.systemsNear(center, 15 * 9.46e15, epochAfter(REFERENCE_EPOCH, years * 31_557_600))
  const [now, later, again] = [await near(large, 0), await near(large, 1000), (await near(small, 1000), await near(small, 0))]
  assert.deepEqual(again, now)
  assert.ok(now.systems.length > 10 && later.systems.some(({ id, distanceM }) => distanceM !== now.systems.find(system => system.id === id)?.distanceM) && small.counts().systems.evictions > 0)
  report({ step: 'bodies in motion', systems: now.systems.length, smallMemory: small.counts() })

  // The same source again changes nothing. Going back to the first release and forward again stops no game and moves no region.
  await imports.request('near-v2', gaiaAdapter.id, { minimumParallaxMas: 20 })
  const repeated = await imports.finish('near-v2', new AbortController().signal)
  assert.deepEqual([repeated.status, repeated.result.layer, repeated.result.records], ['staged', null, 0])
  const publisher = universePublisher(db)
  await publisher.activate('universe-v1', active.release)
  await observe(core, 'back at the first release', () => delay(Math.min(aloneMs, 8000)))
  await publisher.activate(active.release, 'universe-v1')
  for (const [id, digest] of Object.entries(await pinned())) if (before[id]) assert.equal(digest, before[id])
  await whole()
  await stop(core)
  assert.deepEqual((await checkRestored(world.mongodbUri, world.mongodbDatabase)).filter(({ level }) => level === 'failed'), [])
  assert.equal((await databaseWorlds(db)).bundles.length, regions.length + 1)

  const collections = (await db.listCollections().toArray()).map(({ name }) => name), sizes = await Promise.all(collections.map(async name => [name, (await db.collection(name).aggregate([{ $collStats: { storageStats: {} } }]).next()).storageStats]))
  const total = of => { const chosen = sizes.filter(([name]) => of(name)), mb = field => +(chosen.reduce((sum, [, stats]) => sum + stats[field], 0) / 1e6).toFixed(1); return { dataMb: mb('size'), storedMb: mb('storageSize'), indexMb: mb('totalIndexSize') } }
  report({ step: 'database', universe: total(name => name.startsWith('universe_') || name.startsWith('world_')), game: total(name => !name.startsWith('universe_') && !name.startsWith('world_')) })
}
module.exports = { qualify }

if (require.main === module) void (async () => {
  const cleanups = [], report = values => console.log(JSON.stringify(values))
  report({ host: cpus()[0].model, cores: availableParallelism(), node: process.version })
  try { await qualify({ after: cleanup => cleanups.push(cleanup) }, { report }) } finally { for (const cleanup of cleanups.reverse()) await cleanup() }
})().catch(error => { console.error(error); process.exitCode = 1 })
