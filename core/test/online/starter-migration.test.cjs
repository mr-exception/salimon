const assert = require('node:assert/strict')
const { test } = require('node:test')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { shipKey } = require('../../dist/ship/ship-custody')
const { physicalCheckpointStore } = require('../../dist/simulation/checkpoints')
const { openStarterCatalog, starterWorldPublication, supersededStarterPublication } = require('../../dist/world/catalog')
const { migrateStarterWorld } = require('../../dist/world/starter-migration')
const { online } = require('./fixture.cjs')

const region = 'starter-s000007'
const planet = 'salimon-fiction:awakening.s000007.p00'
const owner = world => world.collection('simulation_metadata').findOne({ _id: 'universe' })

async function newCharacter(core, account) {
  const client = await core.connect(await account.login())
  const { status, result } = await client.ask({ kind: 'provision' })
  assert.equal(status, 'accepted')
  return { client, ...result }
}

/** Rewrite a stopped database's timeline and checkpoints to what a version 1 Core leaves behind. */
async function asVersionOne(world) {
  const { timeline, fence } = await owner(world)
  const epoch = JSON.parse(timeline)[1]
  const transact = (_fence, action) => world.db.client.withSession(session => session.withTransaction(() => action(session)))
  const store = publication => physicalCheckpointStore(world.db, publication, epoch, transact, 5000)
  const { value: { manifest, state } } = await store(starterWorldPublication).retained(region, fence).next()
  await world.collection('simulation_checkpoint_heads').deleteMany({})
  await world.collection('simulation_checkpoint_manifests').deleteMany({})
  const old = store(supersededStarterPublication)
  await old.publish(await old.stage({ regionId: region, fence, tick: manifest.tick, epoch: manifest.epoch }, manifest.watermark, state))
  await world.collection('simulation_metadata').updateOne({ _id: 'universe' },
    { $set: { timeline: JSON.stringify([supersededStarterPublication, epoch]) } })
}

test('a version 1 database keeps its runs and reservations and gains the new sites', { timeout: 60_000 }, async t => {
  const world = await online(t)
  assert.equal(await migrateStarterWorld(world.db, 5000), 'fresh')
  let core = await world.start()
  const { world: publication } = await openStarterCatalog()
  // Version 1 only knew the first two sites.
  const later = publication.starter.sites.slice(2).map(site => ({ _id: shipKey('canonical', planet, site.id) }))
  await world.collection('starter_site_reservations').insertMany(later)
  const accounts = [await world.account('First'), await world.account('Second')]
  const settlers = []
  for (const account of accounts) settlers.push(await newCharacter(core, account))
  await settlers[0].client.ask({ kind: 'enter' })
  assert.equal(await core.close(), undefined)
  await world.collection('starter_site_reservations').deleteMany({ _id: { $in: later.map(row => row._id) } })
  await asVersionOne(world)
  const siteId = `site:${planet}:arrival`
  const outcropId = region + ':west:mineral'
  const depletion = { _id: shipKey(siteId, outcropId), siteId, outcropId, removedGrams: 5000 }
  await world.collection('world_outcrop_depletion').insertOne({ ...depletion, publication: { ...supersededStarterPublication } })

  const kept = ['characters', 'ship_custody', 'stasis_pods', 'spawn_bindings', 'starter_site_reservations', 'presence_records']
  const contents = () => Promise.all(kept.map(name => world.collection(name).find().sort({ _id: 1 }).toArray()))
  const before = await contents()
  const stopped = await owner(world)
  await assert.rejects(world.start(), /owner or timeline unavailable/)

  await world.collection('simulation_metadata').updateOne({ _id: 'universe' }, { $set: { expiresAt: new Date(Date.now() + 60_000) } })
  await assert.rejects(migrateStarterWorld(world.db, 5000), /Stop the running gameplay owner/)
  assert.equal((await owner(world)).timeline, stopped.timeline)
  await world.collection('simulation_metadata').updateOne({ _id: 'universe' }, { $set: { expiresAt: new Date(0) } })

  // A failed checkpoint check must leave the old world intact.
  const heads = world.collection('simulation_checkpoint_heads')
  const [head] = await heads.find().toArray()
  await heads.updateOne({ _id: head._id }, { $set: { 'entries.0.digest': '0'.repeat(64) } })
  await assert.rejects(migrateStarterWorld(world.db, 5000), /No verified physical checkpoint/)
  assert.deepEqual({ ...await owner(world), expiresAt: 0 }, { ...stopped, expiresAt: 0 })
  await heads.replaceOne({ _id: head._id }, head)

  const command = spawnSync(process.execPath, [join(__dirname, '../../dist/world/migrate-starter.js')], { encoding: 'utf8',
    env: { ...process.env, ...world.env, NODE_ENV: 'test', API_PUBLIC_URL: world.config.apiPublicUrl,
      CLIENT_PUBLIC_URL: world.config.clientPublicUrl, MONGODB_URI: world.mongodbUri, MONGODB_DATABASE: world.mongodbDatabase } })
  assert.equal(command.status, 0, command.stderr)
  assert.equal(JSON.parse(command.stdout).outcome, 'migrated')
  assert.equal(await migrateStarterWorld(world.db, 5000), 'current')
  assert.deepEqual(await contents(), before)
  assert.deepEqual(await world.collection('world_outcrop_depletion').findOne(),
    { ...depletion, publication: { ...starterWorldPublication } })

  // This depletion has no operation behind it, and an owner refuses balances it cannot explain.
  await assert.rejects(world.start(), /No verified physical checkpoint/)
  await world.collection('world_outcrop_depletion').deleteOne({ _id: depletion._id })
  core = await world.start()
  const returned = await core.connect(await accounts[0].login())
  const resumed = await returned.ask({ kind: 'enter' })
  assert.equal(resumed.result.kind, 'reconnected')
  assert.equal(resumed.result.runId, settlers[0].runId)
  const second = await core.connect(await accounts[1].login())
  assert.equal((await second.ask({ kind: 'enter' })).result.runId, settlers[1].runId)
  const third = await newCharacter(core, await world.account('Third'))
  assert.equal((await third.client.ask({ kind: 'enter' })).result.kind, 'admitted')
  const sites = (await world.collection('ship_custody').find().toArray()).map(ship => ship.state.starter.siteId)
  assert.equal(new Set(sites).size, 3)
})

test('the migration refuses a database of another world', async t => {
  const world = await online(t)
  await world.collection('simulation_metadata').insertOne({ _id: 'universe', fence: 1, owner: null, expiresAt: new Date(0),
    timeline: JSON.stringify([{ ...starterWorldPublication, revision: 'other' }, {}]) })
  await assert.rejects(migrateStarterWorld(world.db, 5000), /unsupported world publication/)
})
