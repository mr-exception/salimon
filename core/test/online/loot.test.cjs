const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, beside, inBay, mineral, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { online } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const lying = client => client.last().entities.filter(({ loot }) => loot)
/** What a person drops who leaves the world where they stand. */
async function abandon({ client }) {
  const { result } = await client.ask({ kind: 'leave' })
  return 'loot:' + result.lootId
}
async function enter(...people) {
  for (const { client } of people) await client.ask({ kind: 'enter' })
  for (const { client } of people) await client.see(({ self }) => self?.cargo)
}

test('what a character drops lies there for everyone, shows its contents only in reach and survives a restart', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const [loser, finder] = [await newCharacter(core, await world.account('Loser')), await newCharacter(core, await world.account('Finder'))]
  await prepare(world, loser, await beside(mineral, 1), { mineral: 3, biomass: 2 })
  await prepare(world, finder, await beside(mineral, 2.5))
  await enter(loser, finder)
  const { frame, carried } = await run(world, loser.runId)
  assert.deepEqual(lying(finder.client), [])

  const id = await abandon(loser)
  await finder.client.see(({ self }) => self.loot)
  const [entity, ...others] = lying(finder.client)
  assert.equal(others.length, 0)
  assert.deepEqual([entity.id, entity.kind, entity.revision, entity.position.offsets.map(Number)], [id, 'object', '0', frame.position])
  const { equipment } = carried.inventory
  assert.deepEqual(finder.client.last().self.loot, [{ id, revision: '0', items: { mineral: 3, biomass: 2 }, gear: equipment.instances, grams: 7500 }])

  // Farther away it is still visible, but not what is in it.
  await finder.client.ask({ kind: 'move', x: 1, y: 0 })
  await finder.client.see(({ self }) => !self.loot)
  await finder.client.ask({ kind: 'move', x: 0, y: 0 })
  assert.equal(lying(finder.client).length, 1)

  assert.equal(await core.close(), undefined)
  core = await world.start()
  const back = await core.connect(await finder.account.login())
  await back.ask({ kind: 'enter' })
  await back.see(({ self }) => self)
  assert.deepEqual(lying(back), [entity])
  assert.equal(core.simulation.ready(), true)
})

test('things dropped aboard stay in the ship, out of reach for someone outside it', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const [owner, guest, outsider] = await Promise.all(['Owner', 'Guest', 'Outsider'].map(async name => newCharacter(core, await world.account(name))))
  const { shipId } = owner
  await prepare(world, guest, inBay(shipId, 5), { biomass: 1 })
  await prepare(world, owner, inBay(shipId, 4.5))
  await enter(owner, guest)
  const id = await abandon(guest)
  await owner.client.see(({ self }) => self.loot?.[0].items.biomass === 1)
  assert.equal(lying(owner.client)[0].position.frameId, 'ship:' + shipId)

  // One metre behind the closed door, on the ground.
  const { state: { starter: { landed } } } = await world.collection('ship_custody').findOne({ shipId })
  await prepare(world, outsider, { position: landed.position.map((value, axis) => value + [.7, 0, 6.3][axis]) })
  assert.equal((await act(owner.client, 'close', shipId + ':entry')).status, 'accepted')
  await enter(outsider)
  await outsider.client.see(({ entities }) => entities.some(entity => entity.id === id))
  assert.equal(outsider.client.last().self.loot, undefined)
  assert.equal(core.simulation.ready(), true)
})
