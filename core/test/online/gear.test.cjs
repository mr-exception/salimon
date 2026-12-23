const assert = require('node:assert/strict')
const { test } = require('node:test')
const { atMachine, drawnBetween, inBay, machine, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { online, until } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const spare = { id: 'gear:0:spare', definitionId: 'suit:basic', remaining: '400/1', location: { kind: 'inventory' } }
const shield = { id: 'gear:0:shield', definitionId: 'module:radiation:t1', remaining: '900/1', location: { kind: 'installed', suitId: spare.id, slot: 0 } }
const inventory = { kind: 'inventory' }, equipped = { kind: 'equipped' }
const toolUpgrade = 'r1-playtest-gathering-tool-v1'

const give = (world, { runId }, ...gear) => world.collection('characters').updateOne({ _id: runId },
  { $push: { 'carried.inventory.equipment.instances': { $each: gear } } })
/** A request about the load that this client currently sees. */
const own = (client, kind, values) => ({ kind, ...values, carriedRevision: client.last().self.cargo.revision })
const moveGear = (client, direction, gearId) => {
  const [{ id, revision }] = client.last().self.storage
  return own(client, 'move-gear', { containerId: id, direction, gearId, storedRevision: revision })
}
const place = (client, gearId, to) => own(client, 'place-gear', { gearId, to })
const located = (cargo, id) => cargo.gear?.find(gear => gear.id === id)?.location
async function settle(client, request, operationId) {
  const answer = await client.ask(request, operationId)
  assert.equal(answer.status, 'accepted', JSON.stringify(request))
  await client.see(({ self }) => self.cargo.revision === answer.result.carriedRevision)
  return answer
}
async function refused(client, ...requests) {
  for (const request of requests) assert.equal((await client.ask(request)).status, 'rejected', JSON.stringify(request))
}

test('a player changes suits and modules, repairs a suit exactly and improves the gathering tool', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const person = await newCharacter(core, await world.account('Tailor'))
  const outside = await newCharacter(core, await world.account('Walker'))
  const { client, runId, shipId } = person
  await prepare(world, person, atMachine(shipId, 'bench'), { mineral: 4 })
  await give(world, person, spare, shield)
  for (const each of [person, outside]) {
    await each.client.ask({ kind: 'enter' })
    await each.client.see(({ self }) => self?.cargo)
  }
  const worn = 'gear:0:starter-suit-' + runId, warmth = 'gear:0:starter-temperature-' + runId
  const { cargo } = client.last().self
  // A carried suit weighs as much as it does with its modules. What is worn adds nothing.
  assert.deepEqual([cargo.gear.length, cargo.grams, cargo.slots], [4, 7500, 2])
  await refused(outside.client, place(outside.client, 'gear:0:starter-suit-' + outside.runId, inventory))

  // There is no room to carry the worn suit as well, and wearing another never swaps silently.
  await refused(client, place(client, worn, inventory), place(client, spare.id, equipped), place(client, 'gear:0:other', equipped),
    own(client, 'switch-suit', { gearId: spare.id, wornId: spare.id }))
  const change = own(client, 'switch-suit', { gearId: spare.id, wornId: worn })
  const changed = await settle(client, change, 'change')
  assert.deepEqual((await client.ask(change, 'change')).result, changed.result)
  assert.deepEqual([located(client.last().self.cargo, spare.id), located(client.last().self.cargo, worn)], [equipped, inventory])
  await refused(client, change, machine(client, 'repair-suit', { gearId: spare.id, amount: '600/1' }))
  await settle(client, own(client, 'switch-suit', { gearId: worn, wornId: spare.id }))

  // The suit goes into the bench with its modules, and only the requested durability is paid for.
  await refused(client, ...['601/1', '0/1', '1200/2'].map(amount => machine(client, 'repair-suit', { gearId: spare.id, amount })),
    machine(client, 'repair-suit', { gearId: worn, amount: '1/1' }))
  const before = client.last()
  await settle(client, machine(client, 'repair-suit', { gearId: spare.id, amount: '600/1' }))
  const during = client.last().self
  assert.deepEqual([during.cargo.gear.length, during.cargo.items, during.ship.bench.job.recipeId], [2, { mineral: 3 }, 'repair'])
  await refused(client, place(client, shield.id, inventory))
  await world.elapse(core, 31)
  await client.see(({ self }) => self.ship.bench.output)
  const after = client.last()
  assert.ok(Math.abs(before.self.ship.chargeJ - after.self.ship.chargeJ - 60_000 - drawnBetween(before, after)) <= 2)
  await settle(client, machine(client, 'claim-output', { machine: 'bench', jobId: 1 }))
  const repaired = client.last().self.cargo.gear
  assert.deepEqual(repaired.filter(({ id }) => [spare.id, shield.id].includes(id)), [{ ...spare, remaining: '1000/1' }, shield])

  const second = { kind: 'installed', suitId: worn, slot: 1 }
  await refused(client, place(client, shield.id, { ...second, slot: 0 }), place(client, spare.id, second), place(client, shield.id, equipped))
  await settle(client, place(client, shield.id, second))
  await settle(client, place(client, warmth, inventory))
  assert.deepEqual([located(client.last().self.cargo, shield.id), located(client.last().self.cargo, warmth)], [second, inventory])

  assert.equal(client.last().self.toolUpgrades, undefined)
  await refused(client, own(client, 'upgrade-tool', { recipeId: 'other' }))
  await settle(client, own(client, 'upgrade-tool', { recipeId: toolUpgrade }))
  await refused(client, own(client, 'upgrade-tool', { recipeId: toolUpgrade }))
  assert.deepEqual([client.last().self.toolUpgrades, client.last().self.cargo.items], [[toolUpgrade], { mineral: 1 }])
  const { carried } = await run(world, runId)
  assert.deepEqual([carried.toolUpgrades, carried.inventory.equipment.instances.length], [[toolUpgrade], 4])
  // The upgrade belongs to the character, so leaving its load behind keeps it.
  assert.equal((await client.ask({ kind: 'leave' })).status, 'accepted')
  assert.deepEqual((await run(world, runId)).carried.toolUpgrades, [toolUpgrade])
  assert.equal(core.simulation.ready(), true)
})

test('two people move gear through one container, and each piece stays unique across a lost reply and a restart', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const accounts = [await world.account('Quartermaster'), await world.account('Recruit')]
  const [first, second] = [await newCharacter(core, accounts[0]), await newCharacter(core, accounts[1])]
  const { shipId } = first, containerId = 'cargo:' + shipId
  const { actorId } = await run(world, second.runId)
  await world.collection('ship_custody').updateOne({ shipId }, { $push: { craftingGrants: { actorId, containerIds: [containerId] } } })
  await prepare(world, first, inBay(shipId, 3.7))
  await prepare(world, second, inBay(shipId, 4.9), { mineral: 7 })
  await give(world, first, spare, shield)
  const people = [first.client, second.client]
  for (const client of people) await client.ask({ kind: 'enter' })
  const at = revision => Promise.all(people.map(client => client.see(({ self }) => self?.storage?.[0].revision === revision)))
  await at('0')
  const [giver, taker] = people
  await refused(giver, moveGear(giver, 'store', 'gear:0:starter-suit-' + first.runId), moveGear(giver, 'store', shield.id),
    moveGear(giver, 'take', spare.id))

  // The connection ends before the reply. The retry finds the one settled move.
  const stored = moveGear(giver, 'store', spare.id)
  void giver.ask(stored, 'stored').catch(() => {})
  await until(async () => (await run(world, first.runId)).carried.revision === 1)
  giver.ws.terminate()
  await until(async () => (await world.collection('presence_records').findOne({ _id: first.runId })).grace)
  const back = people[0] = await core.connect(await accounts[0].login())
  await back.ask({ kind: 'enter' })
  assert.equal((await back.ask(stored, 'stored')).result.kind, 'gear-moved')
  await at('1')
  const [hold] = taker.last().self.storage
  assert.deepEqual([hold.gear, hold.grams, hold.slots], [[spare, shield], 3500, 1])
  // Seven kilograms leave no room for it.
  await refused(taker, moveGear(taker, 'take', spare.id))
  assert.equal((await taker.ask({ ...own(taker, 'move-items', { containerId, direction: 'store', itemId: 'mineral', count: 7 }), storedRevision: '1' })).status, 'accepted')
  await at('2')
  // Gear and items share the slots of one container.
  assert.deepEqual([back.last().self.storage[0].items, back.last().self.storage[0].slots], [{ mineral: 7 }, 3])
  const race = await Promise.all(people.map(client => client.ask(moveGear(client, 'take', spare.id))))
  assert.deepEqual(race.map(({ status }) => status).sort(), ['accepted', 'rejected'])
  await at('3')

  assert.equal(await core.close(), undefined)
  core = await world.start()
  const winner = race.findIndex(({ status }) => status === 'accepted')
  const again = await core.connect(await accounts[winner].login())
  await again.ask({ kind: 'enter' })
  await again.see(({ self }) => self?.storage)
  assert.deepEqual([again.last().self.storage[0].gear, located(again.last().self.cargo, spare.id)], [undefined, inventory])
  const records = await world.collection('characters').find().toArray()
  const { state } = await world.collection('ship_custody').findOne({ shipId })
  const everything = [...records.map(({ carried }) => carried.inventory), ...Object.values(state.stores)]
    .flatMap(({ equipment }) => equipment?.instances.map(({ id }) => id) ?? [])
  assert.equal(everything.filter(id => [spare.id, shield.id].includes(id)).length, 2)
  assert.equal(new Set(everything).size, everything.length)
  assert.equal(everything.length, 6)
})
