const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { online, until } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const biomass = 'starter-s000007:west:biomass', mineral = 'starter-s000007:west:mineral'
const run = (world, runId) => world.collection('characters').findOne({ _id: runId })
const act = (client, action, targetId) => client.ask({ kind: 'interact', action, targetId })
const deposit = (client, id) => client.last().entities.find(entity => entity.id === id)?.deposit.remaining
const removed = async (world, id) => (await world.collection('world_outcrop_depletion').findOne({ outcropId: id }))?.removedGrams ?? 0

async function newCharacter(core, account) {
  const client = await core.connect(await account.login())
  const { result } = await client.ask({ kind: 'provision' })
  return { client, account, ...result }
}

/** Skip the walk and earlier work: set a character's place and load before it enters. */
async function prepare(world, { runId }, frame, items = {}) {
  const { frame: landing } = await run(world, runId)
  await world.collection('characters').updateOne({ _id: runId },
    { $set: { frame: { ...landing, ...frame }, 'carried.inventory.items': items } })
}
async function beside(id, metres) {
  const { source, world } = await openStarterCatalog()
  const [x, z] = world.resources.outcrops.find(outcrop => outcrop.id === id).tangent_xz_meters
  return { position: source.terrain.surfacePointM([x + metres, z]) }
}
async function gather(client, id) {
  assert.equal((await act(client, 'equip-tool', 'gathering-tool')).status, 'accepted')
  assert.equal((await act(client, 'gather', id)).status, 'accepted')
}

test('two players empty one outcrop together without overdrawing it', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const people = await Promise.all(['Digger', 'Miner'].map(async name => newCharacter(core, await world.account(name))))
  await Promise.all(people.map(async (person, index) => prepare(world, person, await beside(biomass, index ? 1 : -1))))
  for (const { client } of people) await client.ask({ kind: 'enter' })
  const [first, second] = people
  await first.client.see(({ self }) => self?.cargo)
  assert.equal(deposit(first.client, biomass), 30)
  assert.equal((await act(first.client, 'gather', biomass)).status, 'rejected')
  await Promise.all(people.map(({ client }) => gather(client, biomass)))
  assert.equal((await act(first.client, 'gather', mineral)).status, 'rejected')
  const empty = () => people.every(({ client }) => client.last().self.gathering?.stopped === 'depleted')
  // Thirty items take longer than one wait allows.
  await until(empty).catch(() => until(empty, 'Outcrop was not emptied'))

  const counts = await Promise.all(people.map(async ({ client, runId }) => {
    const { carried } = await run(world, runId)
    const { cargo } = client.last().self
    assert.deepEqual(cargo.items, carried.inventory.items)
    assert.equal(cargo.revision, String(carried.revision))
    // Each item is its own settlement, so the revision counts them.
    assert.equal(carried.revision, cargo.items.biomass)
    assert.equal(cargo.grams, 500 * cargo.items.biomass)
    return cargo.items.biomass
  }))
  assert.equal(counts[0] + counts[1], 30)
  assert.ok(Math.min(...counts) >= 10, String(counts))
  assert.equal(await removed(world, biomass), 15_000)
  assert.equal(deposit(second.client, biomass), 0)
  assert.equal((await act(second.client, 'gather', biomass)).status, 'rejected')

  // What clients were shown never ran ahead of, or behind, the shared balance.
  const shown = first.client.messages.filter(({ kind, self }) => kind === 'snapshot' && self?.cargo)
  for (const { entities, self } of shown) {
    const { remaining } = entities.find(({ id }) => id === biomass).deposit
    assert.ok((self.cargo.items.biomass ?? 0) + remaining <= 30)
  }

  // A clean restart recovers the spent outcrop and the load.
  assert.equal(await core.close(), undefined)
  const next = await world.start()
  const back = await next.connect(await first.account.login())
  await back.ask({ kind: 'enter' })
  await back.see(({ self }) => self?.cargo)
  assert.equal(deposit(back, biomass), 0)
  assert.equal(back.last().self.cargo.items.biomass, counts[0])
  assert.equal(next.simulation.ready(), true)
})

test('gathering stops at a full load, when walking and when the connection ends, and keeps partial work', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const person = await newCharacter(core, await world.account('Packer'))
  await prepare(world, person, await beside(mineral, 2), { mineral: 9 })
  const { client, runId } = person
  await client.ask({ kind: 'enter' })
  await gather(client, mineral)
  await client.see(({ self }) => self?.gathering?.progress > .4)
  const push = await client.ask({ kind: 'move', x: 0, y: 1 })
  await client.see(({ self }) => self.lastProcessedInputSequence === push.sequence && self.gathering.stopped === 'moved')
  await client.ask({ kind: 'move', x: 0, y: 0 })
  assert.equal((await run(world, runId)).carried.revision, 0)
  assert.equal((await act(client, 'gather', mineral)).status, 'accepted')
  await client.see(({ self }) => self.gathering.targetId)
  assert.ok(client.last().self.gathering.progress > .4)
  await client.see(({ self }) => self.gathering.stopped === 'full')
  assert.deepEqual(client.last().self.cargo.items, { mineral: 10 })
  assert.equal(await removed(world, mineral), 1000)
  assert.equal((await act(client, 'gather', mineral)).status, 'rejected')

  client.ws.terminate()
  const back = await core.connect(await person.account.login())
  await until(async () => (await world.collection('presence_records').findOne({ _id: runId })).grace)
  assert.equal((await back.ask({ kind: 'enter' })).result.kind, 'reconnected')
  await back.see(({ self }) => self?.cargo)
  assert.equal(back.last().self.gathering, undefined)
  assert.deepEqual(back.last().self.cargo.items, { mineral: 10 })
})
