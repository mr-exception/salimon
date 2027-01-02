const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { test } = require('node:test')
const { checkRestored } = require('../../dist/backup-check')
const { starterSiteKeys } = require('../../dist/characters/canonical-starter-allocation')
const { openConfiguredGameplay } = require('../../dist/online/runtime-config')
const { freshSurvival } = require('../../dist/survival/survival')
const { approvedWorlds, publishedWorlds, starterWorldPublication, supersededStarterPublications } = require('../../dist/world/catalog')
const { addPlanets, databaseWorlds, movePlanets, removePlanets } = require('../../dist/world/planet-migration')
const { openWorldRegistry, registryReference } = require('../../dist/world/registry')
const { migrateStarterWorld } = require('../../dist/world/starter-migration')
const { atMachine, machine, prepare } = require('./cargo-fixture.cjs')
const { online, settings, until } = require('./fixture.cjs')
const { fixtureWorlds } = require('../world/fixture-worlds.cjs')

const options = { timeout: 120_000 }
const [home, bare, other] = ['starter-s000007', 'starter-s000006-p00', 'starter-s000007-p01']

async function universe(t, { worlds = fixtureWorlds(t), startingRegions } = {}) {
  const world = await online(t, { transport: { connections: 40 }, world: { worlds, ...(startingRegions && { startingRegions }) } })
  const { worlds: opened } = await openWorldRegistry(worlds.registry, worlds.root)
  const keys = opened.map(({ bundle: { bodyId, regionId }, sites }) => ({ regionId, keys: sites.map(({ id }) => starterSiteKeys(bodyId, regionId, id)[0]) }))
  const reservations = world.collection('starter_site_reservations')
  return { ...world, worlds, reservations,
    /** Take sites as runs of long ago did, except for some free ones in each region. */
    async take(free) {
      const taken = new Set((await reservations.find().toArray()).map(({ _id }) => _id))
      for (const { regionId, keys: sites } of keys) {
        const left = sites.filter(key => !taken.has(key)), rows = left.slice(free[regionId] ?? 0).map(_id => ({ _id, shipId: 'earlier' }))
        if (rows.length) await reservations.insertMany(rows)
      }
    },
    async player(core, name) {
      const account = await world.account(name)
      return { account, client: await core.connect(await account.login()) }
    },
    regionOf: async runId => (await world.collection('characters').findOne({ _id: runId })).frame.regionId }
}

test('more runs than one planet holds begin on random planets, each on a site of its own, and a new one after a death', options, async t => {
  const world = await universe(t, { startingRegions: [home, bare, other] })
  const core = await world.start()
  const players = []
  for (let index = 0; index < 20; index++) players.push(await world.player(core, 'Settler' + index))
  const begin = async ({ client }, index) => {
    // A repeated request at the same time and a second one compete with the first.
    const [first, again, second] = await Promise.all([client.ask({ kind: 'provision' }, 'settler-' + index), client.ask({ kind: 'provision' }, 'settler-' + index), client.ask({ kind: 'provision' })])
    assert.deepEqual([first.status, again.status, second.status], ['accepted', 'accepted', 'rejected'])
    assert.deepEqual(again.result, first.result)
    return first.result
  }
  const begun = []
  // Two at a time, because a region of the fixture holds only eight waiting requests.
  for (let index = 0; index < 20; index += 2) begun.push(...await Promise.all([0, 1].map(next => begin(players[index + next], index + next))))
  assert.equal(new Set(begun.map(({ runId }) => runId)).size, 20)
  const ships = await world.collection('ship_custody').find().toArray()
  assert.equal(new Set(ships.map(({ state }) => state.starter.siteId)).size, 20)
  for (const name of ['characters', 'stasis_pods', 'starter_site_reservations']) assert.equal(await world.collection(name).countDocuments(), 20, name)
  const regions = new Set(ships.map(({ regionId }) => regionId))
  assert.ok(regions.size > 1)
  for (const { regionId, state: { starter } } of ships) assert.equal(starter.landed.regionId, regionId)

  // The first settler dies. The account starts again on a free site, and the old ship and site stay.
  const [{ client }] = players, [{ runId, shipId }] = begun
  await world.collection('characters').updateOne({ _id: runId }, { $set: { vitals: { ...freshSurvival(), health: 0 } } })
  await client.ask({ kind: 'enter' })
  await until(async () => (await world.collection('characters').findOne({ _id: runId })).status === 'dead')
  const next = await client.ask({ kind: 'provision' })
  assert.equal(next.status, 'accepted')
  assert.notEqual(next.result.runId, runId)
  const entered = await client.ask({ kind: 'enter' })
  assert.equal(entered.result.runId ?? next.result.runId, next.result.runId)
  assert.equal(entered.result.frame.regionId, await world.regionOf(next.result.runId))
  assert.ok(await world.collection('ship_custody').findOne({ shipId }))
  assert.equal(await world.reservations.countDocuments(), 21)

  // Coming back never chooses again.
  client.ws.close()
  await client.closed
  const back = await core.connect(await players[0].account.login())
  assert.equal((await back.ask({ kind: 'provision' })).status, 'rejected')
  assert.equal((await back.ask({ kind: 'enter' })).result.frame.regionId, entered.result.frame.regionId)
  assert.equal(await world.reservations.countDocuments(), 21)
})

test('a full planet leaves the choice to the next one, and nothing begins when all are full', options, async t => {
  const world = await universe(t, { startingRegions: [home, bare, other] })
  let core = await world.start()
  await world.take({ [bare]: 1 })
  const rivals = [await world.player(core, 'RivalA'), await world.player(core, 'RivalB')]
  const answers = await Promise.all(rivals.map(({ client }, index) => client.ask({ kind: 'provision' }, 'rival-' + index)))
  assert.deepEqual(answers.map(({ status }) => status).sort(), ['accepted', 'unavailable'])
  const winner = answers.findIndex(({ status }) => status === 'accepted'), { result } = answers[winner]
  assert.equal(await world.regionOf(result.runId), bare)
  // The other one learns that it can ask again, and nothing was created for it.
  assert.deepEqual(answers[1 - winner].result, { kind: 'no-start', retryAfterS: 30 })
  assert.equal(await world.collection('characters').countDocuments(), 1)

  // Everybody gets the same answer again, also from a new Core.
  for (const restart of [false, true]) {
    if (restart) {
      assert.equal(await core.close(), undefined)
      core = await world.start()
      for (const rival of rivals) rival.client = await core.connect(await rival.account.login())
    }
    for (const [index, { client }] of rivals.entries()) {
      const { status, result } = await client.ask({ kind: 'provision' }, 'rival-' + index)
      assert.deepEqual([status, result], [answers[index].status, answers[index].result])
    }
  }
  assert.equal(await world.collection('characters').countDocuments(), 1)
  assert.equal(await world.collection('stasis_pods').countDocuments(), 1)
  assert.equal(core.simulation.ready(), true)
})

test('without more open planets, runs begin only on the first one', options, async t => {
  const world = await universe(t)
  const core = await world.start()
  await world.take({ [home]: 1, [bare]: 16, [other]: 16 })
  const first = await world.player(core, 'Opener'), { result } = await first.client.ask({ kind: 'provision' })
  assert.equal(await world.regionOf(result.runId), home)
  const late = await world.player(core, 'Latecomer')
  assert.equal((await late.client.ask({ kind: 'provision' }, 'late')).status, 'unavailable')
  assert.equal(await world.collection('characters').countDocuments(), 1)
  // The same request works as soon as there is a place.
  await world.reservations.deleteOne({ _id: (await world.reservations.findOne({ shipId: 'earlier', _id: /s000007\.p00/ }))._id })
  await world.collection('universe_starter_places').updateMany({ state: 'invalid' }, { $set: { checkedAt: new Date(0), reason: 'unavailable' } })
  const begun = await late.client.ask({ kind: 'provision' }, 'late')
  assert.deepEqual([begun.status, await world.regionOf(begun.result.runId)], ['accepted', home])
  assert.deepEqual((await late.client.ask({ kind: 'provision' }, 'late')).result, begun.result)
  assert.deepEqual([await world.collection('universe_starter_places').countDocuments({ state: 'claimed' }), await world.collection('characters').countDocuments()], [2, 2])
  await assert.rejects(universe(t, { startingRegions: ['starter-unknown'] }).then(world => world.start()), /only begin in a region that runs/)
})

test('a stopped database gets the new planets and keeps everything, and loses them again only while nobody began there', options, async t => {
  const worlds = { registry: publishedWorlds }, startingRegions = [home]
  const world = await universe(t, { worlds, startingRegions }), { db } = world
  assert.equal(await addPlanets(db), 'fresh')
  let core = await world.start()
  const { client, account } = await world.player(core, 'Keeper')
  const { result: run } = await client.ask({ kind: 'provision' })
  await prepare(world, run, atMachine(run.shipId, 'core'), { biomass: 3 })
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.ship)
  const load = { kind: 'load-fuel', values: { slot: 1, itemId: 'biomass' } }
  const fueled = await client.ask(machine(client, load.kind, load.values), 'keeper-fuel')
  assert.equal(fueled.status, 'accepted')
  await assert.rejects(addPlanets(db), /Stop the running gameplay owner/)
  assert.equal(await core.close(), undefined)

  const contents = async () => {
    const names = (await db.listCollections().toArray()).map(({ name }) => name).filter(name => !['simulation_metadata', 'sessions'].includes(name)).sort()
    return Object.fromEntries(await Promise.all(names.map(async name => [name, await world.collection(name).find().sort({ _id: 1 }).toArray()])))
  }
  const universeRow = () => world.collection('simulation_metadata').findOne({ _id: 'universe' })
  const before = await contents(), stopped = await universeRow()
  const setTimeline = publication => world.collection('simulation_metadata').updateOne({ _id: 'universe' },
    { $set: { timeline: JSON.stringify([publication, JSON.parse(stopped.timeline)[1]]) } })

  // An older or unknown publication has to be moved first, and a failure changes nothing.
  for (const publication of [supersededStarterPublications[2], { ...starterWorldPublication, revision: 'other' }]) {
    await setTimeline(publication)
    await assert.rejects(addPlanets(db), /unsupported world publication/)
  }
  await setTimeline(starterWorldPublication)
  const [first, ...rest] = publishedWorlds.bundles
  await assert.rejects(movePlanets(db, publishedWorlds, { ...approvedWorlds, bundles: [{ ...first, station: null }, ...rest] }), /disagree about a planet/)
  await world.collection('character_loot_outcomes').insertOne({ _id: 'stray', frame: { regionId: 'starter-s000006-p00' } })
  await assert.rejects(addPlanets(db), /already begun/)
  await world.collection('character_loot_outcomes').deleteOne({ _id: 'stray' })
  assert.deepEqual(await universeRow(), stopped)

  const command = direction => spawnSync(process.execPath, [join(__dirname, '../../dist/world/migrate-planets.js'), direction], { encoding: 'utf8',
    env: { ...process.env, ...world.env, NODE_ENV: 'test', API_PUBLIC_URL: world.config.apiPublicUrl, CLIENT_PUBLIC_URL: world.config.clientPublicUrl,
      MONGODB_URI: world.mongodbUri, MONGODB_DATABASE: world.mongodbDatabase } })
  assert.equal(command('sideways').status, 1)
  const added = command('add')
  assert.equal(added.status, 0, added.stderr)
  assert.equal(JSON.parse(added.stdout).outcome, 'migrated')
  assert.equal(await addPlanets(db), 'current')
  assert.equal(await migrateStarterWorld(db, 5000), 'current')
  assert.deepEqual(await contents(), before)
  assert.deepEqual(JSON.parse((await universeRow()).timeline), [registryReference(approvedWorlds), JSON.parse(stopped.timeline)[1]])
  assert.equal(await databaseWorlds(db), approvedWorlds)
  // A Core that may run one region says so instead of starting a part of the universe.
  await assert.rejects(openConfiguredGameplay(world.config, { AUTH_ENABLED: 'true', GAMEPLAY_ENABLED: 'true', GAMEPLAY_TRANSFER_KEY: world.transferKey.toString('base64'),
    GAMEPLAY_SETTINGS: JSON.stringify(settings) }), ({ variable }) => variable === 'GAMEPLAY_SETTINGS.simulation.regions')
  // Nor does it open a planet that the database does not have.
  await assert.rejects(openConfiguredGameplay(world.config, { AUTH_ENABLED: 'true', GAMEPLAY_ENABLED: 'true', GAMEPLAY_TRANSFER_KEY: world.transferKey.toString('base64'),
    GAMEPLAY_SETTINGS: JSON.stringify({ ...settings, simulation: { ...settings.simulation, regions: 4 }, startingRegions: ['starter-s000002-p00'] }) }),
  ({ variable }) => variable === 'GAMEPLAY_SETTINGS.startingRegions')
  // Core with one planet cannot open it any more.
  await assert.rejects(world.start(), /timeline unavailable/)

  worlds.registry = approvedWorlds
  core = await world.start()
  const back = await core.connect(await account.login())
  const entered = await back.ask({ kind: 'enter' })
  assert.equal(entered.result.runId ?? run.runId, run.runId)
  await back.see(({ self }) => self?.ship)
  assert.equal(back.last().self.cargo.items.biomass, 2)
  // The outcome from before is still known.
  assert.deepEqual((await back.ask(machine(back, load.kind, load.values), 'keeper-fuel')).status, 'rejected')
  assert.equal(await core.close(), undefined)

  // Nobody began on a new planet, so they can go, and come back later without having to catch up.
  assert.equal(await removePlanets(db), 'migrated')
  assert.equal(await world.collection('simulation_checkpoint_heads').countDocuments(), 1)
  worlds.registry = publishedWorlds
  core = await world.start()
  assert.equal(await core.close(), undefined)
  assert.equal(await addPlanets(db), 'migrated')
  worlds.registry = approvedWorlds
  startingRegions[0] = 'starter-s000006-p00'
  core = await world.start()
  const pioneer = await world.player(core, 'Pioneer'), { result: begun } = await pioneer.client.ask({ kind: 'provision' })
  assert.equal(await world.regionOf(begun.runId), 'starter-s000006-p00')
  assert.equal(await core.close(), undefined)
  await assert.rejects(removePlanets(db), /already begun/)
  for (const [name, query] of [['characters', { _id: begun.runId }], ['ship_custody', { shipId: begun.shipId }], ['stasis_pods', { _id: begun.podId }]]) await world.collection(name).deleteMany(query)
  await assert.rejects(removePlanets(db), /already begun/)
  assert.equal(await databaseWorlds(db), approvedWorlds)
})

test('the check of a backup opens every planet that the database has', options, async t => {
  const world = await universe(t, { worlds: { registry: approvedWorlds }, startingRegions: approvedWorlds.bundles.map(({ regionId }) => regionId) })
  const core = await world.start()
  const { client } = await world.player(core, 'Saver')
  assert.equal((await client.ask({ kind: 'provision' })).status, 'accepted')
  await client.ask({ kind: 'enter' })
  client.ws.close()
  assert.equal(await core.close(), undefined)
  const findings = await checkRestored(world.mongodbUri, world.mongodbDatabase)
  assert.deepEqual(findings.filter(({ level }) => level === 'failed'), [])
  assert.match(findings.at(-1).text, /^Core opens the world/)
  await world.collection('simulation_checkpoint_heads').updateOne({ _id: bare }, { $set: { _id: bare, entries: [{ digest: '0'.repeat(64), generation: '1' }] } })
  assert.match((await checkRestored(world.mongodbUri, world.mongodbDatabase)).find(({ level }) => level === 'failed').text, /checkpoint of the world is damaged/)
})
