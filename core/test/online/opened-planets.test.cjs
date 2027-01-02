const assert = require('node:assert/strict')
const { test } = require('node:test')
const { checkRestored } = require('../../dist/backup-check')
const { migrateUniverse } = require('../../dist/universe/baseline')
const { closePlanet, openPlanet } = require('../../dist/universe/opening')
const { places } = require('../../dist/universe/pool')
const { starterPreparer } = require('../../dist/universe/preparer')
const { releaseUniverse } = require('../../dist/universe/release-command')
const { activeRelease } = require('../../dist/universe/store')
const { openUniverse } = require('../../dist/universe/universe')
const { approvedWorlds, openCelestialCatalog, publishedWorlds } = require('../../dist/world/catalog')
const { databaseWorlds } = require('../../dist/world/planet-migration')
const { databaseDocuments } = require('../../dist/world/stored-worlds')
const { online, until } = require('./fixture.cjs')

const home = publishedWorlds.bundles[0].regionId
async function prepared(t, count = 1) {
  const worlds = { registry: publishedWorlds }, startingRegions = [home], world = await online(t, { world: { worlds, startingRegions } }), { db } = world
  await migrateUniverse({ mongodbUri: world.mongodbUri, mongodbDatabase: world.mongodbDatabase })
  await releaseUniverse(db, 'complete-v1', [])
  const prepare = async number => {
    const preparer = starterPreparer(db, { prepared: number, concurrent: 1, region: { bodies: 60, radiusLy: 4, mostLy: 20 } })
    assert.ok(await preparer.claim())
    await preparer.reconcile()
    assert.equal(await preparer.fill(), 'full')
    await db.collection('universe_starter_preparer').updateOne({}, { $set: { expiresAt: new Date(0) } })
  }
  await prepare(count)
  return { ...world, worlds, startingRegions, prepare, waiting: () => places(db).find({ place: 'prepared', state: 'ready' }).sort({ readyAt: 1 }).toArray(),
    async reload() { worlds.registry = await databaseWorlds(db); worlds.root = databaseDocuments(db) } }
}

test('an owner opens a prepared planet, new runs begin there, and everybody else stays as they were', { timeout: 120_000 }, async t => {
  const world = await prepared(t, 2), { db } = world, [{ regionId, bodyId }, other] = await world.waiting()
  await assert.rejects(openPlanet(db, regionId), /Start Core once/)
  let core = await world.start()
  const keeper = await world.account('Keeper'), first = await core.connect(await keeper.login()), { result: kept } = await first.ask({ kind: 'provision' })
  await first.ask({ kind: 'enter' })
  // A planet that is only prepared is no place to begin, and a running Core cannot change its planets.
  assert.equal((await db.collection('characters').findOne({ _id: kept.runId })).frame.regionId, home)
  await assert.rejects(openPlanet(db, regionId), /Stop the running gameplay owner/)
  await assert.rejects(openPlanet(db, 'starter-mw-0000000000000000'), /not prepared/)
  assert.equal(await databaseWorlds(db), publishedWorlds)
  assert.equal(await core.close(), undefined)

  assert.equal(await openPlanet(db, regionId), 'migrated')
  assert.equal(await openPlanet(db, regionId), 'current')
  const registry = await databaseWorlds(db)
  assert.deepEqual(registry.bundles.map(bundle => bundle.regionId), [home, regionId])
  // The catalog has the planet as the game runs it, and the other prepared one is still what it was.
  const universe = await openUniverse(db, await activeRelease(db)), record = await universe.byId(bodyId)
  assert.deepEqual([record.orbit.eccentricity, record.documents.length, record.rotation], [0, 3, undefined])
  await world.prepare(2)
  assert.ok((await world.waiting()).some(place => place.regionId === other.regionId))
  const celestial = await openCelestialCatalog(registry, databaseDocuments(db))
  assert.ok(celestial.startingPlanets.some(({ id }) => id === bodyId))

  await world.reload()
  core = await world.start()
  const back = await core.connect(await keeper.login())
  assert.equal((await back.ask({ kind: 'enter' })).result.frame.regionId, home)
  world.startingRegions[0] = regionId
  const settler = await world.account('Settler'), client = await core.connect(await settler.login())
  const [begun, again] = await Promise.all([client.ask({ kind: 'provision' }, 'settle'), client.ask({ kind: 'provision' }, 'settle')])
  assert.deepEqual([begun.status, again.result], ['accepted', begun.result])
  const entered = await client.ask({ kind: 'enter' })
  assert.equal(entered.result.frame.regionId, regionId)
  await client.see(({ self }) => self?.characterId === begun.result.runId)
  // The client hears once what it needs for the new planet, before it sees it, and nothing that the player has to find.
  const heard = client.messages.filter(({ kind }) => kind === 'world')
  assert.equal(heard.length, 1)
  const { definition } = heard[0]
  assert.deepEqual([definition.bodyId, definition.regionId, definition.revision], [bodyId, regionId, client.last().catalogRevision])
  assert.ok(client.messages.indexOf(heard[0]) < client.messages.findIndex(({ kind, catalogRevision }) => kind === 'snapshot' && catalogRevision === definition.revision))
  assert.doesNotMatch(JSON.stringify(definition), /seed|outcrop|site|scout/i)
  await back.see(({ self }) => self)
  assert.ok(!JSON.stringify(back.messages).includes(bodyId) && !JSON.stringify(back.messages).includes(regionId) && !JSON.stringify(client.messages).includes(other.bodyId))

  // Walking works there, and the character is still there after a restart.
  assert.equal((await client.ask({ kind: 'move', x: 1, y: 0 })).status, 'accepted')
  await client.ask({ kind: 'move', x: 0, y: 0 })
  assert.equal(await core.close(), undefined)
  await assert.rejects(closePlanet(db, regionId), /already begun/)
  core = await world.start()
  const returned = await core.connect(await settler.login())
  assert.equal((await returned.ask({ kind: 'enter' })).result.runId ?? begun.result.runId, begun.result.runId)
  await returned.see(({ self }) => self?.characterId === begun.result.runId)
  assert.equal(await core.close(), undefined)
  // A restored backup brings its own planets.
  assert.deepEqual((await checkRestored(world.mongodbUri, world.mongodbDatabase)).filter(({ level }) => level === 'failed'), [])
})

test('an opened planet can go again while nobody has begun there, and the next one opens beside what stays', { timeout: 120_000 }, async t => {
  const world = await prepared(t, 2), { db } = world, [one, two] = await world.waiting()
  assert.equal(await (await world.start()).close(), undefined)
  assert.equal(await openPlanet(db, one.regionId), 'migrated')
  await assert.rejects(closePlanet(db, home), /only closes planets/)
  assert.equal(await closePlanet(db, one.regionId), 'migrated')
  assert.equal(await closePlanet(db, one.regionId), 'current')
  assert.equal(await databaseWorlds(db), publishedWorlds)
  assert.equal(await openPlanet(db, two.regionId), 'migrated')
  await world.reload()
  const core = await world.start()
  assert.equal(Object.keys(core.simulation.metrics()).length, 2)
  await until(() => core.simulation.ready())
  assert.equal(await core.close(), undefined)
  // Changed documents are noticed before anything runs.
  await db.collection('world_documents').updateOne({ _id: new RegExp(two.regionId + '-world') }, [{ $set: { text: { $concat: ['$text', ' '] } } }])
  await assert.rejects(world.start())
})

test('a run whose answer was lost in a crash is found again', { timeout: 60_000 }, async t => {
  const world = await online(t), { db } = world, account = await world.account('Lost')
  let core = await world.start()
  const client = await core.connect(await account.login())
  client.ask({ kind: 'provision' }, 'lost').catch(() => undefined)
  await until(() => db.collection('characters').findOne({ accountId: account.id }))
  client.ws.terminate()
  await core.close()
  core = await world.start()
  const back = await core.connect(await account.login())
  const answers = await Promise.all([0, 1, 2].map(() => back.ask({ kind: 'provision' }, 'lost')))
  const run = await db.collection('characters').findOne({ accountId: account.id })
  for (const { status, result } of answers) assert.deepEqual([status, result.runId], ['accepted', run._id])
  const claimed = await places(db).find({ state: 'claimed' }).toArray()
  assert.deepEqual(claimed.map(({ claim: { runId, shipId } }) => [runId, shipId]), [[run._id, run.ownedShipId]])
  for (const name of ['characters', 'ship_custody', 'stasis_pods', 'starter_site_reservations']) assert.equal(await db.collection(name).countDocuments(), 1, name)
})
