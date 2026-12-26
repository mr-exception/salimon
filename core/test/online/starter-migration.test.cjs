const assert = require('node:assert/strict')
const { test } = require('node:test')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { shipKey } = require('../../dist/ship/ship-custody')
const { openStarterCatalog, starterWorldPublication, supersededStarterPublications } = require('../../dist/world/catalog')
const { freshScoutModules } = require('../../dist/ship/scout-modules')
const { migrateStarterWorld } = require('../../dist/world/starter-migration')
const { PLAYTEST_FUEL_CATALOG_VERSION, SCOUT_FUEL_CATALOG_VERSION } = require('../../dist/power/scoutFuelCatalog')
const { atMachine, itemJ, machine, prepare, systemsJ } = require('./cargo-fixture.cjs')
const { online, rewriteCheckpoint, until } = require('./fixture.cjs')

const region = 'starter-s000007'
const planet = 'salimon-fiction:awakening.s000007.p00'
const owner = world => world.collection('simulation_metadata').findOne({ _id: 'universe' })

async function newCharacter(core, account) {
  const client = await core.connect(await account.login())
  const { status, result } = await client.ask({ kind: 'provision' })
  assert.equal(status, 'accepted')
  return { client, ...result }
}

/** The Core that every Scout had before the approved balance, with the same items loaded. */
const playtestCore = ({ systemsWatts, ...core }) => ({ ...core,
  power: { ...core.power, capacityQ: 120_000_000, freeQ: 30_000_000, safetyTargetQ: 0, safetyQ: 0 },
  fuel: { ...core.fuel, catalogVersion: PLAYTEST_FUEL_CATALOG_VERSION, maxWatts: 10_000,
    queue: core.fuel.queue.map(slot => slot && { ...slot, generatedJ60: String(BigInt(slot.generatedJ60) / 1000n) }) } })
/** Version 3 already had the approved Core. No earlier version had modules that wear. */
const earlierCore = ({ revision }) => revision.endsWith('-v3') ? core => core : playtestCore
const earlierMachines = publication => ({ machines: { modules, ...machines }, ...live }) => ({ ...live, machines: earlierCore(publication)(machines) })
const earlierPod = { maximumDurability: 51_840_001, used: 1000 }

/** Rewrite a stopped database to what a Core of an earlier publication leaves behind. Its checkpoint
 * misses the last outcome, as after a crash. */
async function asVersion(world, publication) {
  const earlier = earlierMachines(publication)
  const { epoch, tick, watermark } = await rewriteCheckpoint(world, { publication, missing: 1, edit: chunks => chunks.map(chunk => {
    if (chunk.kind !== 'scheduler') return chunk
    const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries: entries.map(earlier) })).toString('base64') }
  }) })
  await world.collection('simulation_metadata').updateOne({ _id: 'universe' },
    { $set: { timeline: JSON.stringify([publication, epoch]) } })
  const events = world.collection('simulation_critical_events')
  const [last] = await events.find().sort({ sequenceKey: -1 }).limit(1).toArray()
  assert.equal(BigInt(last.sequenceKey), BigInt(watermark) + 1n)
  const { machines, ...change } = JSON.parse(last.recovery)
  assert.ok(machines)
  await events.updateOne({ _id: last._id }, { $set: { tick, recovery: JSON.stringify({ ...change, machines: machines.map(earlier) }) } })
  const ships = world.collection('ship_custody')
  for (const { _id, state } of await ships.find().toArray()) {
    await ships.updateOne({ _id }, { $set: { 'state.funding': earlierCore(publication)(state.funding) }, $unset: { 'state.modules': 1 } })
  }
  const { maximumDurability, used } = earlierPod
  await world.collection('stasis_pods').updateMany({}, { $set: { 'power.rating.maximumDurability': maximumDurability, 'power.durability': maximumDurability - used } })
}

for (const [index, superseded] of supersededStarterPublications.entries()) test(`a version ${index + 1} database keeps its runs, sites and fuel and refits its Scouts`, { timeout: 60_000 }, async t => {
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
  const [{ client, shipId }] = settlers
  await prepare(world, settlers[0], atMachine(shipId, 'core'), { mineral: 2 })
  await client.ask({ kind: 'enter' })
  // The fuel has to be the last outcome.
  await until(() => world.collection('wreck_custody').countDocuments())
  for (const slot of [0, 1]) {
    await client.see(({ self }) => self?.ship?.revision === String(slot))
    assert.equal((await client.ask(machine(client, 'load-fuel', { slot, itemId: 'mineral' }))).status, 'accepted')
  }
  assert.equal(await core.close(), undefined)
  await world.collection('starter_site_reservations').deleteMany({ _id: { $in: later.map(row => row._id) } })
  await asVersion(world, superseded)
  const siteId = `site:${planet}:arrival`
  const outcropId = region + ':west:mineral'
  const depletion = { _id: shipKey(siteId, outcropId), siteId, outcropId, removedGrams: 5000 }
  await world.collection('world_outcrop_depletion').insertOne({ ...depletion, publication: { ...superseded } })
  const notes = { _id: settlers[1].runId, version: 1, accountId: accounts[1].id, marks: { revision: 3, entries: [] }, visits: { revision: 0, entries: [] } }
  await world.collection('field_journals').insertOne({ ...notes, publication: { ...superseded } })
  const marker = { _id: 'marker:here', version: 1, regionId: 'starter-s000007', runId: settlers[1].runId, itemId: 'field-marker-kit:v1', revision: 0, name: 'Camp',
    frame: (await world.collection('characters').findOne({ _id: settlers[1].runId })).frame, tick: { fence: 1, tick: '1' } }
  await world.collection('field_markers').insertOne({ ...marker, publication: { ...superseded } })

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
  const migrated = await contents()
  const shipsAt = kept.indexOf('ship_custody')
  for (const [at, { state }] of migrated[shipsAt].entries()) {
    const { funding } = state, old = before[shipsAt][at].state.funding
    assert.deepEqual([funding.power.capacityQ, funding.power.safetyTargetQ, funding.fuel.maxWatts, funding.systemsWatts],
      [60e9 * 60, 3e9 * 60, 20e6, 5000])
    if (superseded.revision.endsWith('-v3')) assert.deepEqual(funding, old)
    else assert.equal(funding.power.freeQ + funding.power.safetyQ, 45e9 * 60)
    assert.deepEqual(state.modules, freshScoutModules())
    delete state.modules
    assert.equal(funding.fuel.catalogVersion, SCOUT_FUEL_CATALOG_VERSION)
    assert.deepEqual([funding.clock, funding.fuel.queue.map(slot => slot?.itemId)], [old.clock, old.fuel.queue.map(slot => slot?.itemId)])
    state.funding = old
  }
  const podsAt = kept.indexOf('stasis_pods')
  for (const [at, pod] of migrated[podsAt].entries()) {
    assert.deepEqual([pod.power.rating.maximumDurability, pod.power.durability], [311_040_001, 311_040_001 - earlierPod.used])
    pod.power = before[podsAt][at].power
  }
  assert.deepEqual(migrated, before)
  assert.deepEqual(await world.collection('world_outcrop_depletion').findOne(),
    { ...depletion, publication: { ...starterWorldPublication } })
  assert.deepEqual(await world.collection('field_journals').findOne(), { ...notes, publication: { ...starterWorldPublication } })
  assert.deepEqual(await world.collection('field_markers').findOne(), { ...marker, publication: { ...starterWorldPublication } })

  // This depletion has no operation behind it, and an owner refuses balances it cannot explain.
  await assert.rejects(world.start(), /No verified physical checkpoint/)
  await world.collection('world_outcrop_depletion').deleteOne({ _id: depletion._id })
  core = await world.start()
  const returned = await core.connect(await accounts[0].login())
  const resumed = await returned.ask({ kind: 'enter' })
  assert.equal(resumed.result.kind, 'reconnected')
  assert.equal(resumed.result.runId, settlers[0].runId)
  // The last outcome, which only its recovery record held, continues with the new Core as well.
  await returned.see(({ self }) => self?.ship)
  const { self: { ship } } = returned.last()
  assert.deepEqual([ship.capacityJ, ship.revision, ship.fuel.filter(Boolean).length], [60e9, '2', 2])
  const converted = itemJ.mineral * (1 - ship.fuel[0].remaining)
  assert.ok(converted > 0)
  // It was committed partway through the first item, and its Core started over at the starting charge.
  assert.ok(Math.abs(systemsJ(returned.last(), converted)) < itemJ.mineral)
  assert.equal(ship.modules.core.maximum, 1000)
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
