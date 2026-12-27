const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, atMachine, beside, gather, machine, mineral, newCharacter, prepare, run, tool } = require('./cargo-fixture.cjs')
const { online } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const items = ({ client }) => client.last().self.cargo.items
const sees = ({ client }, check) => client.see(({ self }) => self?.cargo && check(self))
async function enter(person) {
  await person.client.ask({ kind: 'enter' })
  await sees(person, () => true)
}
async function takeTool(person) {
  await sees(person, ({ loot }) => loot?.some(({ items }) => items['gathering-tool']))
  const { cargo, loot } = person.client.last().self, { id, revision } = loot.find(({ items }) => items['gathering-tool'])
  const { status } = await person.client.ask({ kind: 'take-loot', lootId: id, lootRevision: revision, itemId: 'gathering-tool', count: 1, carriedRevision: cargo.revision })
  assert.equal(status, 'accepted')
}

test('a new character and one from before get one tool, which others can find, and no second one comes by itself', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const [newcomer, veteran] = await Promise.all(['Newcomer', 'Veteran'].map(async name => newCharacter(core, await world.account(name))))
  await prepare(world, newcomer, await beside(mineral, 1))
  await prepare(world, veteran, await beside(mineral, 2.5), { mineral: 3 })
  // This is how characters were stored before tools were items.
  await world.collection('characters').updateMany({}, { $unset: { 'carried.toolIssued': '' } })
  await world.collection('characters').updateOne({ _id: veteran.runId }, { $set: { 'carried.toolUpgrades': ['r1-playtest-gathering-tool-v1'] } })
  await enter(newcomer)
  await enter(veteran)
  assert.deepEqual([items(newcomer), items(veteran)], [tool, { ...tool, mineral: 3 }])
  assert.deepEqual(veteran.client.last().self.toolUpgrades, ['r1-playtest-gathering-tool-v1'])
  assert.equal(newcomer.client.last().self.cargo.grams, 1000)

  // Leaving the world out here drops it like anything else.
  await newcomer.client.ask({ kind: 'leave' })
  await takeTool(veteran)
  await sees(veteran, ({ cargo }) => cargo.items['gathering-tool'] === 2 && cargo.slots === 3)

  assert.equal(await core.close(), undefined)
  core = await world.start()
  for (const person of [newcomer, veteran]) {
    person.client = await core.connect(await person.account.login())
    await enter(person)
  }
  assert.deepEqual([items(newcomer), items(veteran)], [{}, { 'gathering-tool': 2, mineral: 3 }])
  assert.equal((await act(newcomer.client, 'equip-tool', 'gathering-tool')).status, 'rejected')
  assert.equal((await run(world, newcomer.runId)).carried.toolIssued, true)
})

test('dropping the tool in hand ends the work, and whoever picks it up can go on', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const [digger, finder] = await Promise.all(['Digger', 'Finder'].map(async name => newCharacter(core, await world.account(name))))
  await prepare(world, digger, await beside(mineral, 1), tool)
  await prepare(world, finder, await beside(mineral, 2))
  await enter(digger)
  await enter(finder)
  await gather(digger.client, mineral)
  await sees(digger, ({ gathering }) => gathering?.progress > .2)
  const { cargo: { revision } } = digger.client.last().self
  assert.equal((await digger.client.ask({ kind: 'drop-items', itemId: 'gathering-tool', count: 1, carriedRevision: revision })).status, 'accepted')
  await sees(digger, ({ gathering }) => gathering?.stopped === 'no-tool')
  assert.deepEqual(items(digger), {})
  assert.equal((await act(digger.client, 'gather', mineral)).status, 'rejected')

  assert.equal((await act(finder.client, 'equip-tool', 'gathering-tool')).status, 'rejected')
  await takeTool(finder)
  await sees(finder, ({ cargo }) => cargo.items['gathering-tool'])
  await gather(finder.client, mineral)
  await sees(finder, ({ cargo }) => cargo.items.mineral === 1)
  assert.equal(core.simulation.ready(), true)
})

test('one mineral makes a new tool at the Fabricator', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const person = await newCharacter(core, await world.account('Maker'))
  await prepare(world, person, atMachine(person.shipId, 'fabricator'), { mineral: 1 })
  await enter(person)
  await sees(person, ({ ship }) => ship)
  assert.equal((await person.client.ask(machine(person.client, 'start-job', { machine: 'fabricator', recipeId: 'gathering-tool' }))).status, 'accepted')
  await sees(person, ({ ship }) => ship.fabricator.job)
  await world.elapse(core, 21)
  await sees(person, ({ ship }) => ship.fabricator.output)
  assert.deepEqual(items(person), {})
  const { output: { jobId } } = person.client.last().self.ship.fabricator
  assert.equal((await person.client.ask(machine(person.client, 'claim-output', { machine: 'fabricator', jobId }))).status, 'accepted')
  await sees(person, ({ cargo }) => cargo.items['gathering-tool'] === 1)
  assert.equal((await act(person.client, 'equip-tool', 'gathering-tool')).status, 'accepted')
})
