const assert = require('node:assert/strict')
const { test } = require('node:test')
const { approvedWorlds } = require('../../dist/world/catalog')
const { registryReference } = require('../../dist/world/registry')
const { fixtureWorlds } = require('../world/fixture-worlds.cjs')
const { act, atMachine, machine, newCharacter, prepare } = require('./cargo-fixture.cjs')
const { online, until, wholeZone } = require('./fixture.cjs')

const options = { timeout: 120_000 }
/** The published planet with a station, one without, and another one with its own. */
const [home, bare, other] = ['starter-s000007', 'starter-s000006-p00', 'starter-s000007-p01']

/** A universe of these planets. `starts` names the region of an account's next run, otherwise it is the first one. */
async function universe(t, worlds = fixtureWorlds(t), extra = {}) {
  const starts = new Map()
  const world = await online(t, { visibility: wholeZone, world: { worlds, startingRegion: accountId => starts.get(accountId) ?? home }, ...extra })
  async function begin(core, name, regionId) {
    const account = await world.account(name)
    starts.set(account.id, regionId)
    return newCharacter(core, account)
  }
  return { ...world, worlds, starts, begin, one: (name, query) => world.collection(name).findOne(query) }
}
const enter = async ({ client, runId }) => {
  assert.equal((await client.ask({ kind: 'enter' })).status, 'accepted')
  await client.see(({ self }) => self?.characterId === runId)
}
const ids = (client, kind) => client.last().entities.filter(entity => entity.kind === kind).map(({ id }) => id).sort()
const revisionOf = ({ worlds: { registry } }, regionId) => registry.bundles.find(bundle => bundle.regionId === regionId).world.revision

test('regions share the clock and the owner, and nobody sees or reaches another region', options, async t => {
  const world = await universe(t)
  const core = await world.start()
  const players = {}
  for (const [name, regionId] of [['Player1', home], ['Player2', bare], ['Player3', other], ['Player4', bare]]) players[name] = { ...await world.begin(core, name, regionId), regionId }
  const everyone = Object.values(players)
  for (const player of everyone) {
    const { frame } = await world.one('characters', { _id: player.runId })
    assert.equal(frame.regionId, player.regionId)
    await enter(player)
  }
  assert.equal(core.simulation.observe().connected, 4)
  for (const { runId, shipId, regionId } of everyone) {
    assert.equal(core.simulation.observe().character(runId).place.regionId, regionId)
    assert.equal(core.simulation.observe().ship(shipId).place.regionId, regionId)
  }

  // Everybody sees only the own planet: its people, ships and ground, and its documents.
  for (const player of everyone) {
    const mates = everyone.filter(({ regionId }) => regionId === player.regionId)
    await player.client.see(({ entities }) => entities.filter(({ kind }) => kind === 'ship').length === mates.length)
    assert.deepEqual(ids(player.client, 'character'), mates.map(({ runId }) => runId).sort())
    assert.deepEqual(ids(player.client, 'ship'), mates.map(({ shipId }) => shipId).sort())
    assert.equal(player.client.last().catalogRevision, revisionOf(world, player.regionId))
    const said = JSON.stringify(player.client.messages.filter(({ kind, self }) => kind === 'snapshot' && self))
    for (const regionId of [home, bare, other]) assert.equal(new RegExp(`${regionId}(?!-p\\d)`).test(said), regionId === player.regionId, regionId)
  }

  // Walking and the things of another region: refused like something that does not exist.
  const { Player1: Ada, Player2: Bo } = players
  assert.equal((await Bo.client.ask({ kind: 'walk-to', frameId: 'planet:' + home, x: 0, y: 0 })).status, 'rejected')
  assert.equal((await Bo.client.ask({ kind: 'interact', action: 'close', targetId: Ada.shipId + ':entry' })).status, 'rejected')
  assert.equal((await Bo.client.ask({ kind: 'move', x: 1, y: 0 })).status, 'accepted')
  const before = Bo.client.last().entities.find(({ id }) => id === Bo.runId).position
  await Bo.client.see(({ entities }) => entities.find(({ id }) => id === Bo.runId).position.offsets.join() !== before.offsets.join())
  await Bo.client.ask({ kind: 'move', x: 0, y: 0 })

  // All regions count the same ticks under one fence, and each keeps checkpoints of its own world.
  const metrics = Object.values(core.simulation.metrics())
  assert.equal(new Set(metrics.map(({ tick }) => tick)).size, 1)
  assert.equal(new Set(metrics.map(({ fence }) => fence)).size, 1)
  const { timeline } = await world.one('simulation_metadata', { _id: 'universe' })
  assert.deepEqual(JSON.parse(timeline)[0], registryReference(world.worlds.registry))
  for (const regionId of [home, bare, other]) {
    assert.equal((await world.one('simulation_checkpoint_manifests', { regionId })).publication.revision, revisionOf(world, regionId))
  }
  // Each station brings its own abandoned Scout. Without one there is none.
  await until(async () => await world.collection('wreck_custody').countDocuments() === 2)
  const wrecks = await world.collection('wreck_custody').find().toArray()
  assert.deepEqual(wrecks.map(({ _id, regionId }) => [regionId, _id]).sort(), [[home, 'wreck:orbital-0'], [other, 'wreck:orbital-0-' + other]])
})

test('simultaneous outcomes of several regions all settle, and each region recovers from its own checkpoints', options, async t => {
  const world = await universe(t)
  let core = await world.start()
  const players = []
  for (const [name, regionId] of [['Player1', home], ['Player2', bare], ['Player3', other]]) players.push({ ...await world.begin(core, name, regionId), regionId })
  for (const player of players) await prepare(world, player, atMachine(player.shipId, 'core'), { biomass: 5 })
  await Promise.all(players.map(enter))

  const feed = async ({ client }, slot) => {
    const { self: { cargo } } = client.last()
    assert.equal((await client.ask(machine(client, 'load-fuel', { slot, itemId: 'biomass' }))).status, 'accepted')
    await client.see(({ self }) => self.cargo.revision !== cargo.revision)
  }
  const fuel = ({ client }) => client.last().self.ship.fuel.filter(Boolean).length
  await Promise.all(players.map(player => feed(player, 1)))
  await world.elapse(core, 20)
  await Promise.all(players.map(player => feed(player, 2)))
  assert.equal(core.simulation.ready(), true)
  const fed = players.map(fuel)
  assert.equal(await core.close(), undefined)

  // One region lost its newer checkpoints. Its outcomes since then are in its own sequence.
  const heads = world.collection('simulation_checkpoint_heads')
  const { entries } = await heads.findOne({ _id: bare })
  assert.ok(entries.length > 1)
  await heads.updateOne({ _id: bare }, { $set: { entries: entries.slice(-1) } })
  core = await world.start()
  const metrics = core.simulation.metrics()
  assert.ok(BigInt(metrics[bare].restoredTick) < BigInt(metrics[home].restoredTick))
  assert.equal(metrics[home].restoredTick, metrics[other].restoredTick)
  for (const [index, player] of players.entries()) {
    player.client = await core.connect(await player.account.login())
    await enter(player)
    await player.client.see(({ self }) => self.ship)
    assert.equal(fuel(player), fed[index])
    assert.equal(player.client.last().self.cargo.items.biomass, 3)
  }

  // Without a checkpoint of one region nothing runs, also not the others.
  await Promise.all(players.map(async ({ client }) => { client.ws.close(); await client.closed }))
  assert.equal(await core.close(), undefined)
  await heads.deleteOne({ _id: other })
  await assert.rejects(world.start(), /already initialized/)
  assert.equal((await world.one('simulation_metadata', { _id: 'universe' })).owner, null)
})

test('a Scout flies around a planet without a station, also through a restart', options, async t => {
  const world = await universe(t)
  let core = await world.start()
  const pilot = await world.begin(core, 'Pilot', bare), { shipId } = pilot
  await prepare(world, pilot, { kind: 'ship-local', supportId: shipId, position: [.9, 0, -3.6] })
  const guest = await world.begin(core, 'Guest', bare)
  await prepare(world, guest, { kind: 'ship-local', supportId: shipId, position: [0, 0, 4.6] })
  for (const player of [pilot, guest]) await enter(player)
  let { client } = pilot
  const ship = () => client.last().entities.find(({ id }) => id === shipId)
  await client.see(({ self }) => self.ship)
  assert.equal((await act(client, 'sit', shipId + ':cockpit')).status, 'accepted')
  assert.equal((await act(guest.client, 'close', shipId + ':entry')).status, 'accepted')
  await client.see(() => ship().door === 'closed')
  const { result: quote } = await client.ask({ kind: 'forecast-flight', program: 'takeoff' })
  assert.equal((await client.ask({ kind: 'start-flight', program: 'takeoff', shipRevision: client.last().self.ship.revision })).status, 'accepted')
  await client.see(() => ship().flight?.status === 'takeoff')
  assert.equal(await core.close(), undefined)
  world.skip(Math.ceil(quote.seconds) + 60)
  core = await world.start()
  client = await core.connect(await pilot.account.login())
  await enter({ client, runId: pilot.runId })
  assert.equal(ship().flight.status, 'orbit')
  assert.ok(Math.abs(Math.hypot(...ship().position.offsets.map(Number)) - 4_280_230 - 100_000) < 1000)
  assert.equal((await act(client, 'sit', shipId + ':cockpit')).status, 'accepted')
  await client.see(({ self }) => self.scanner?.powered)
  await client.see(({ entities }) => entities.some(({ kind }) => kind === 'scanner-contact'))
  assert.equal(client.last().entities.some(({ contact }) => contact?.as === 'station'), false)
})

test('a retried operation finds its outcome in the region that decided it', options, async t => {
  const world = await universe(t)
  const core = await world.start()
  const account = await world.account('Traveller')
  const client = await core.connect(await account.login())
  world.starts.set(account.id, other)
  const first = await client.ask({ kind: 'provision' }, 'the-run')
  assert.equal(first.status, 'accepted')
  // Without the record of the other region, this would begin a second run or refuse.
  world.starts.set(account.id, bare)
  assert.deepEqual((await client.ask({ kind: 'provision' }, 'the-run')).result, first.result)
  assert.equal((await client.ask({ kind: 'provision' }, 'the-again')).status, 'rejected')
  assert.equal(await world.collection('characters').countDocuments(), 1)
  const { frame } = await world.one('characters', { _id: first.result.runId })
  assert.equal(frame.regionId, other)

  await enter({ client, runId: first.result.runId })
  assert.equal(client.last().catalogRevision, revisionOf(world, other))
  client.ws.close()
  await client.closed
  // The end of the connection reached the region of the character.
  await until(async () => (await world.one('presence_records', { _id: first.result.runId }))?.grace)
  const again = await core.connect(await account.login())
  assert.equal((await again.ask({ kind: 'enter' })).result.kind, 'reconnected')
})

test('the database belongs to the registry that it began with', options, async t => {
  const world = await universe(t)
  const core = await world.start()
  const before = await world.one('simulation_metadata', { _id: 'universe' })
  assert.equal(await core.close(), undefined)
  const { registry } = world.worlds
  world.worlds.registry = { ...registry, bundles: registry.bundles.slice(0, 2) }
  await assert.rejects(world.start(), /owner or timeline unavailable/)
  world.worlds.registry = registry
  assert.equal((await world.one('simulation_metadata', { _id: 'universe' })).fence, before.fence)
  await world.start()
})

test('the four approved planets run in one Core', options, async t => {
  const world = await universe(t, { registry: approvedWorlds })
  const core = await world.start()
  const regions = approvedWorlds.bundles.map(({ regionId }) => regionId)
  assert.deepEqual(Object.keys(core.simulation.metrics()), regions)
  for (const [index, regionId] of regions.entries()) {
    const player = await world.begin(core, 'Pioneer' + index, regionId)
    await enter(player)
    assert.equal((await world.one('characters', { _id: player.runId })).frame.regionId, regionId)
  }
  assert.equal(core.simulation.observe().connected, 4)
})
