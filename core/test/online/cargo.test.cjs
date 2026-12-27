const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, beside, biomass, gather, inBay, mineral, move, newCharacter, prepare, removed, run, tool } = require('./cargo-fixture.cjs')
const { online, until } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const deposit = (client, id) => client.last().entities.find(entity => entity.id === id)?.deposit.remaining

test('two players empty one outcrop together without overdrawing it', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const people = await Promise.all(['Digger', 'Miner'].map(async name => newCharacter(core, await world.account(name))))
  await Promise.all(people.map(async (person, index) => prepare(world, person, await beside(biomass, index ? 1 : -1), tool)))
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
    assert.equal(cargo.grams, 1000 + 500 * cargo.items.biomass)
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
  await prepare(world, person, await beside(mineral, 2), { ...tool, mineral: 8 })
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
  assert.deepEqual(client.last().self.cargo.items, { ...tool, mineral: 9 })
  assert.equal(await removed(world, mineral), 1000)
  assert.equal((await act(client, 'gather', mineral)).status, 'rejected')

  client.ws.terminate()
  const back = await core.connect(await person.account.login())
  await until(async () => (await world.collection('presence_records').findOne({ _id: runId })).grace)
  assert.equal((await back.ask({ kind: 'enter' })).result.kind, 'reconnected')
  await back.see(({ self }) => self?.cargo)
  assert.equal(back.last().self.gathering, undefined)
  assert.deepEqual(back.last().self.cargo.items, { ...tool, mineral: 9 })
})

test('a player moves whole items to and from ship storage in reach, once per request', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const owner = await newCharacter(core, await world.account('Stower'))
  const stranger = await newCharacter(core, await world.account('Stranger'))
  await prepare(world, owner, inBay(owner.shipId), { mineral: 6 })
  await prepare(world, stranger, inBay(owner.shipId, 3.3), { mineral: 1 })
  for (const { client } of [owner, stranger]) await client.ask({ kind: 'enter' })
  const { client, runId, shipId } = owner
  await client.see(({ self }) => self?.storage)
  const holds = (carried, stored) => client.see(({ self: { cargo, storage } }) =>
    (cargo.items.mineral ?? 0) === carried && (storage[0].items.mineral ?? 0) === stored)
  await holds(6, 0)

  const first = move(client, 'store', 4)
  const moved = await client.ask(first, 'store-4')
  assert.equal(moved.status, 'accepted')
  assert.deepEqual(moved.result, { ...first, kind: 'items-moved', carriedRevision: '1', storedRevision: '1' })
  await holds(2, 4)
  // The same request reports its first outcome. It cannot be reused for another one.
  assert.deepEqual((await client.ask(first, 'store-4')).result, moved.result)
  assert.equal((await client.ask({ ...first, count: 1 }, 'store-4')).status, 'rejected')
  for (const request of [first, move(client, 'take', 5), move(client, 'store', 1, 'biomass'), move(client, 'store', 1, 'unknown'),
    { ...move(client, 'take'), containerId: 'cargo:other' }, { ...move(client, 'take'), storedRevision: '0' }]) {
    assert.equal((await client.ask(request)).status, 'rejected', JSON.stringify(request))
  }
  // No refusal may stop the world for everyone.
  assert.equal(core.simulation.ready(), true)
  await holds(2, 4)

  // Two requests that saw the same contents cannot both settle.
  const race = [move(client, 'take', 3), move(client, 'store', 2)]
  const statuses = (await Promise.all(race.map(request => client.ask(request)))).map(({ status }) => status)
  assert.deepEqual(statuses.sort(), ['accepted', 'rejected'])
  await holds(5, 1)

  // Standing beside someone's storage shows and grants nothing.
  assert.equal(stranger.client.last().self.storage, undefined)
  assert.equal((await stranger.client.ask({ ...move(client, 'take'), carriedRevision: '0' })).status, 'rejected')

  // The connection ends before the acknowledgement. The retry finds one settled transfer.
  const lost = move(client, 'store', 5)
  void client.ask(lost, 'lost').catch(() => {})
  await until(async () => (await run(world, runId)).carried.revision === 3)
  client.ws.terminate()
  const back = await core.connect(await owner.account.login())
  await until(async () => (await world.collection('presence_records').findOne({ _id: runId })).grace)
  assert.equal((await back.ask({ kind: 'enter' })).result.kind, 'reconnected')
  const retried = await back.ask(lost, 'lost')
  assert.equal(retried.status, 'accepted')
  assert.equal(retried.result.carriedRevision, '3')
  await back.see(({ self }) => self?.storage?.[0].items.mineral === 6 && !self.cargo.items.mineral)

  // Out of reach, storage is neither shown nor usable.
  const far = move(back, 'take')
  await back.ask({ kind: 'move', x: 0, y: 1 })
  await back.see(({ self }) => !self.storage)
  assert.equal((await back.ask(far)).status, 'rejected')
  assert.deepEqual((await run(world, runId)).carried.inventory.items, {})
  assert.deepEqual((await world.collection('ship_custody').findOne({ shipId })).state.stores['cargo:' + shipId].items, { mineral: 6 })
})

test('two people sharing one container cannot take the same items', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const people = await Promise.all(['Host', 'Partner'].map(async name => newCharacter(core, await world.account(name))))
  const [{ shipId }, partner] = people
  const containerId = 'cargo:' + shipId
  const { actorId } = await run(world, partner.runId)
  await world.collection('ship_custody').updateOne({ shipId }, { $push: { craftingGrants: { actorId, containerIds: [containerId] } },
    $set: { [`state.stores.${containerId}.items`]: { mineral: 7 } } })
  await Promise.all(people.map((person, index) => prepare(world, person, inBay(shipId, index ? 4.9 : 3.7))))
  for (const { client } of people) await client.ask({ kind: 'enter' })
  for (const { client } of people) await client.see(({ self }) => self?.storage)
  const accepted = [0, 0]
  for (let left = 7; left > 0; left--) {
    for (const { client } of people) await client.see(({ self }) => self.storage[0].items.mineral === left)
    // Both ask for the same item at once.
    const answers = await Promise.all(people.map(({ client }) => client.ask(move(client, 'take'))))
    assert.deepEqual(answers.map(({ status }) => status).sort(), ['accepted', 'rejected'])
    accepted[answers.findIndex(({ status }) => status === 'accepted')]++
  }
  for (const [index, { client, runId }] of people.entries()) {
    await client.see(({ self }) => !self.storage[0].items.mineral)
    assert.equal(client.last().self.storage[0].revision, '7')
    assert.equal((await run(world, runId)).carried.inventory.items.mineral ?? 0, accepted[index])
  }
  assert.equal(accepted[0] + accepted[1], 7)
})
