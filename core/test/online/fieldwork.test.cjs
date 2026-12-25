const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openStarterField } = require('../../dist/exploration/starter-field')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { inBay, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { online, until } = require('./fixture.cjs')

const options = { timeout: 60_000 }
async function ground(point) {
  const { source } = await openStarterCatalog()
  return { position: source.terrain.surfacePointM(point) }
}
const journal = (world, runId) => world.collection('field_journals').findOne({ _id: runId })
const enter = async client => {
  assert.equal((await client.ask({ kind: 'enter' })).status, 'accepted')
  await client.see(({ self }) => self)
}
const walk = (client, x) => client.ask({ kind: 'move', x, y: 0 })

test('only walking into a region records a visit, and it outlives reconnects, restarts and sleep', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const walker = await newCharacter(core, await world.account('Walker')), other = await newCharacter(core, await world.account('Other'))
  const { runId } = walker
  let { client } = walker
  // One metre before the edge of the central surface region, clear of every landing site.
  await prepare(world, walker, await ground([31, 18]))
  assert.equal(await journal(world, runId), null)
  await enter(client)
  await enter(other.client)
  const first = await until(async () => (await journal(world, runId))?.visits.entries.length === 1 && journal(world, runId))
  await walk(client, 1)
  const second = await until(async () => (await journal(world, runId)).visits.entries.length === 2 && journal(world, runId))
  await walk(client, 0)
  const [centre, east] = second.visits.entries
  assert.deepEqual(first.visits.entries, [centre])
  const field = openStarterField(await openStarterCatalog())
  const frame = (await run(world, runId)).frame
  assert.equal(east.regionId, field.visit({ ...frame, position: east.position }).regionId)
  assert.deepEqual([second.accountId, second.marks], [walker.account.id, { revision: 0, entries: [] }])
  assert.deepEqual((await journal(world, other.runId)).visits.entries.length, 1)

  // Losing the connection and restarting Core moves nobody.
  client.ws.close()
  await client.closed
  client = await core.connect(await walker.account.login())
  await until(async () => (await client.ask({ kind: 'enter' })).status === 'accepted')
  assert.equal(await core.close(), undefined)
  core = await world.start()
  client = await core.connect(await walker.account.login())
  await enter(client)
  assert.deepEqual(await journal(world, runId), second)

  await walk(client, -1)
  const third = await until(async () => (await journal(world, runId)).visits.revision === 3 && journal(world, runId))
  assert.deepEqual(third.visits.entries.map(({ regionId }) => regionId), [east.regionId, centre.regionId])
  assert.equal(core.simulation.ready(), true)
})

test('someone aboard a Scout visits nothing', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const passenger = await newCharacter(core, await world.account('Passenger'))
  await prepare(world, passenger, inBay(passenger.shipId))
  await enter(passenger.client)
  await passenger.client.see(({ tick }) => BigInt(tick) > 0n)
  const { tick } = passenger.client.last()
  await passenger.client.see(snapshot => BigInt(snapshot.tick) > BigInt(tick) + 60n)
  assert.equal(await journal(world, passenger.runId), null)
})
