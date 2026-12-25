const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { online, until } = require('./fixture.cjs')
const { openStarterCatalog } = require('../../dist/world/catalog')

const options = { timeout: 120_000 }
const left = ({ self }, id) => {
  const gear = self.cargo.gear.find(entry => entry.id === id)
  if (!gear) return 0
  const [n, d] = gear.remaining.split('/').map(Number)
  return n / d
}
/** Ground beyond the safe square, where only radiation acts. */
async function outside(x) {
  const { source } = await openStarterCatalog()
  return { position: source.terrain.surfacePointM([x, 0]) }
}
async function fit(world, { runId }, remaining) {
  const id = 'gear:0:shield-' + runId, suitId = 'gear:0:starter-suit-' + runId
  await world.collection('characters').updateOne({ _id: runId }, { $push: { 'carried.inventory.equipment.instances':
    { id, definitionId: 'module:radiation:t1', remaining, location: { kind: 'installed', suitId, slot: 1 } } } })
  return id
}
const committed = async (world, runId, id) => (await run(world, runId)).carried.inventory.equipment.instances.find(gear => gear.id === id)

test('radiation wears a module and then builds up, through a restart and a logout, and nothing is won back', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Wanderer')
  const person = await newCharacter(core, account)
  const { runId } = person
  await prepare(world, person, await outside(160))
  const shield = await fit(world, person, '30/1')
  let { client } = person
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.cargo)
  assert.deepEqual(client.last().self.climate, { temperatureC: 24, radiation: 1, toxicity: 0 })
  await world.elapse(core, 10)
  await client.see(snapshot => left(snapshot, shield) <= 20)
  assert.equal(client.last().self.exposure, undefined)
  // Wear is not a change that the player made, so its requests stay valid.
  assert.equal(client.last().self.cargo.revision, '0')
  // Only the visit that began when it entered has committed anything since.
  assert.ok(left({ self: { cargo: { gear: [await committed(world, runId, shield)] } } }, shield) > 29)

  const before = left(client.last(), shield)
  assert.equal(await core.close(), undefined)
  world.skip(3600)
  core = await world.start()
  client = await core.connect(await account.login())
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.cargo)
  // An hour without Core wears nothing. The restart committed what the character had already lost.
  assert.ok(left(client.last(), shield) <= before && left(client.last(), shield) > before - 5)
  const [n, d] = (await committed(world, runId, shield)).remaining.split('/').map(Number)
  assert.ok(n / d <= before && n / d > before - 5)

  await world.elapse(core, 40)
  await client.see(({ self }) => self.exposure?.radiation > 15)
  assert.equal(client.last().self.cargo.gear.some(({ id }) => id === shield), false)
  assert.equal(client.last().self.vitals.health, 200)
  assert.equal((await client.ask({ kind: 'leave' })).status, 'accepted')
  const { carried, exposure } = await run(world, runId)
  assert.deepEqual(carried.inventory.equipment.instances.map(({ id, location }) => [id, location.kind]), [[shield, 'destroyed']])
  assert.ok(Number(exposure.radiation.split('/')[0]) > 0)
  // What stays behind does not include the module that is gone.
  const { equipment } = await world.collection('character_loot_outcomes').findOne({ runId })
  assert.deepEqual(equipment.map(({ definitionId }) => definitionId), ['suit:basic', 'module:temperature:t1'])
  await client.ask({ kind: 'enter' })
  // Back in the pod, the buildup recovers in the shelter of the Scout.
  await client.see(({ self }) => self?.climate?.radiation === 0)
  assert.ok(client.last().self.exposure.radiation > 0)
  await world.elapse(core, 20)
  await client.see(({ self }) => !self.exposure)
})

test('a character that stays outside dies of the hazard once and leaves its things there', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Straggler')
  const person = await newCharacter(core, account)
  const { client, runId } = person
  const place = await outside(160)
  await prepare(world, person, place, { mineral: 2 })
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.cargo)
  await world.elapse(core, 290)
  await client.see(({ self }) => self.exposure?.radiation === 100 && self.exposure.harm[0] === 'radiation' && self.vitals.health < 15)
  await world.elapse(core, 15)
  await until(() => world.collection('character_terminal_outcomes').findOne({ _id: runId }))
  assert.equal(await core.close(), undefined)
  core = await world.start()
  const back = await core.connect(await account.login())
  const { result } = await back.ask({ kind: 'enter' })
  assert.deepEqual([result.kind, result.outcome.cause], ['terminal', 'hazard'])
  const loot = await world.collection('character_loot_outcomes').find({ runId }).toArray()
  assert.deepEqual(loot.map(({ frame, items }) => [frame.position, items]), [[place.position, { mineral: 2 }]])
  assert.equal(await world.collection('character_terminal_outcomes').countDocuments({}), 1)
})
