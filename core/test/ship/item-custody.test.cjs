const assert = require('node:assert/strict')
const { test } = require('node:test')
const { WHOLE_ITEM_CATALOG } = require('../../dist/crafting/catalog')
const { openItemCustody } = require('../../dist/ship/item-custody')
const { shipKey, shipTransaction } = require('../../dist/ship/ship-custody')
const { OperationRejected } = require('../../dist/simulation/critical-operations')
const { starterWorldPublication } = require('../../dist/world/catalog')
const { outcropDepletion } = require('../../dist/world/outcrop-depletion')
const { fixture } = require('../characters/fixture.cjs')

const regionId = 'zone', shipId = 'scout', containerId = 'cargo:scout', siteId = 'site:planet:arrival'
const mineral = { id: 'zone:mineral', itemId: 'mineral', initialGrams: 60_000 }
const biomass = { id: 'zone:biomass', itemId: 'biomass', initialGrams: 15_000 }
const binding = name => ({ characterId: name, actorId: 'actor-' + name, regionId, shipId: 'ship-of-' + name })
const tool = { 'gathering-tool': 1 }
const inventory = (items = {}) => ({ capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items })

async function custody(t, people = { a: tool, b: tool }, stored = {}) {
  const { db } = await fixture(t)
  await db.collection('characters').insertMany(Object.entries(people).map(([name, items]) => ({ _id: name, actorId: 'actor-' + name,
    status: 'alive', version: 1, accountId: name, carried: { regionId, shipId: 'ship-of-' + name, revision: 0, inventory: inventory(items) } })))
  await db.collection('ship_custody').insertOne({ _id: shipKey(regionId, shipId), regionId, shipId, revision: 0, watermark: 0,
    state: { shipId, untouched: { kept: true }, stores: { [containerId]: { id: containerId, shipId, capacityGrams: 50_000, capacitySlots: 12,
      quantities: {}, items: stored } } },
    containers: [{ id: containerId, shipId }],
    // Both people may use this container. Anyone else needs a grant first.
    craftingGrants: ['a', 'b'].map(name => ({ actorId: 'actor-' + name, containerIds: [containerId] })) })
  await db.collection('ship_operation_sequences').insertOne({ _id: regionId, sequence: 0 })
  const items = openItemCustody(db, outcropDepletion(db, starterWorldPublication, siteId))
  const transact = work => db.client.withSession(session => session.withTransaction(() => work(session), shipTransaction))
  const ship = () => db.collection('ship_custody').findOne({ shipId })
  const held = async name => (await db.collection('characters').findOne({ _id: name })).carried
  /** Every gram: carried by anyone, stored aboard and left in the ground. */
  async function total(id) {
    const { gramsPerItem } = WHOLE_ITEM_CATALOG[id]
    const people = await db.collection('characters').find().toArray()
    const rows = await db.collection('world_outcrop_depletion').find().toArray()
    const count = [...people.map(({ carried }) => carried.inventory.items[id] ?? 0),
      (await ship()).state.stores[containerId].items[id] ?? 0].reduce((sum, value) => sum + value, 0)
    const deposit = id === 'mineral' ? mineral : biomass
    return count * gramsPerItem + deposit.initialGrams - (rows.find(row => row.outcropId === deposit.id)?.removedGrams ?? 0)
  }
  const gather = (name, deposit, remaining, carriedRevision) =>
    transact(session => items.gather(binding(name), deposit, { remaining, carriedRevision }, session))
  const transfer = (name, request) => transact(session =>
    items.transfer(binding(name), shipId, { containerId, count: 1, itemId: 'mineral', ...request }, session))
  const left = deposit => transact(session => items.remaining(deposit, session))
  return { db, items, transact, ship, held, total, gather, transfer, left }
}

test('two people racing for the last item share one balance, and only one is credited', async t => {
  const world = await custody(t)
  await world.db.collection('world_outcrop_depletion').insertOne({ _id: shipKey(siteId, mineral.id), siteId, outcropId: mineral.id,
    publication: { ...starterWorldPublication }, removedGrams: 58_000 })
  const before = await world.total('mineral')
  assert.equal(await world.left(mineral), 2)
  for (const remaining of [2, 1]) {
    const carried = await Promise.all(['a', 'b'].map(world.held))
    const race = await Promise.allSettled(['a', 'b'].map((name, index) => world.gather(name, mineral, remaining, carried[index].revision)))
    assert.deepEqual(race.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
    assert.match(race.find(({ status }) => status === 'rejected').reason.message, /Stale outcrop balance/)
    assert.equal(await world.left(mineral), remaining - 1)
  }
  await assert.rejects(world.gather('a', mineral, 0, (await world.held('a')).revision), /depleted/)
  assert.equal(await world.total('mineral'), before)
  // A spent outcrop keeps its record.
  assert.equal((await world.db.collection('world_outcrop_depletion').findOne()).removedGrams, 60_000)
})

test('a full inventory, a stale revision and a rolled back write leave both sides unchanged', async t => {
  const world = await custody(t, { a: { ...tool, mineral: 9 }, b: { ...tool, biomass: 1 }, c: {} })
  await assert.rejects(world.gather('a', mineral, 60, 0), /capacity/)
  await assert.rejects(world.gather('b', biomass, 30, 1), /Stale character inventory/)
  await assert.rejects(world.gather('b', biomass, 29, 0), /Stale outcrop balance/)
  await assert.rejects(world.gather('c', biomass, 30, 0), /needs a tool/)
  await assert.rejects(world.transact(async session => {
    await world.items.gather(binding('b'), biomass, { remaining: 30, carriedRevision: 0 }, session)
    throw Error('Lost before commit')
  }), /Lost before commit/)
  assert.equal(await world.db.collection('world_outcrop_depletion').countDocuments(), 0)
  const { revision, inventory: kept } = await world.held('b')
  assert.deepEqual({ revision, kept }, { revision: 0, kept: inventory({ ...tool, biomass: 1 }) })

  const gathered = await world.gather('b', biomass, 30, 0)
  assert.equal(gathered.remaining, 29)
  assert.deepEqual(gathered.carried, { revision: 1, inventory: inventory({ ...tool, biomass: 2 }) })
  assert.deepEqual((await world.held('b')).inventory, gathered.carried.inventory)
  assert.equal(await world.left(biomass), 29)
  // The same settlement can never apply twice.
  await assert.rejects(world.gather('b', biomass, 30, 0), /Stale/)
})

test('transfers check the grant, both revisions, stock and capacity, and change nothing else aboard', async t => {
  const world = await custody(t, { a: { mineral: 6 }, b: {}, stranger: { mineral: 1 } }, { biomass: 80 })
  const store = { direction: 'store', count: 4, carriedRevision: 0, storedRevision: 0 }
  await assert.rejects(world.transfer('stranger', { ...store, count: 1 }), /not authorized/)
  await assert.rejects(world.transfer('a', { ...store, containerId: 'cargo:other' }), /not authorized/)
  await assert.rejects(world.transfer('a', { ...store, carriedRevision: 1 }), /Stale transfer/)
  await assert.rejects(world.transfer('a', { ...store, storedRevision: 1 }), /Stale transfer/)
  for (const count of [0, -1, 1.5, 7]) await assert.rejects(world.transfer('a', { ...store, count }), OperationRejected)
  await assert.rejects(world.transfer('a', { ...store, itemId: 'unknown' }), OperationRejected)
  await assert.rejects(world.transfer('a', { ...store, direction: 'take', itemId: 'biomass', count: 9 }), /capacity/)
  assert.equal((await world.ship()).revision, 0)

  const done = await world.transfer('a', store)
  assert.deepEqual(done.carried, { revision: 1, inventory: inventory({ mineral: 2 }) })
  assert.deepEqual(done.stored.inventory.items, { biomass: 80, mineral: 4 })
  assert.equal(done.stored.revision, 1)
  const { state, revision } = await world.ship()
  assert.equal(revision, 1)
  assert.deepEqual(state.stores[containerId].items, done.stored.inventory.items)
  assert.deepEqual(state.untouched, { kept: true })
  await assert.rejects(world.transfer('a', store), /Stale transfer/)
  const last = await world.transfer('a', { ...store, count: 2, carriedRevision: 1, storedRevision: 1 })
  assert.deepEqual(last.carried.inventory.items, {})
  assert.equal((await world.transact(session => world.items.stored(regionId, 'actor-stranger', session))).length, 0)
})

test('simultaneous transfers of the same stock settle once and conserve every item', async t => {
  const world = await custody(t, { a: { ...tool, biomass: 3 }, b: tool }, { mineral: 1 })
  const before = await Promise.all(['mineral', 'biomass'].map(world.total))
  const take = { direction: 'take', carriedRevision: 0, storedRevision: 0 }
  const race = await Promise.allSettled(['a', 'b'].map(name => world.transfer(name, take)))
  assert.deepEqual(race.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
  assert.deepEqual((await world.ship()).state.stores[containerId].items, {})

  // Both people retry random moves and gathering against whatever revisions they last saw.
  let seed = 7
  const random = limit => (seed = seed * 48271 % 2147483647) % limit
  const act = async name => {
    const { revision } = await world.held(name)
    const stored = (await world.ship()).revision
    if (random(3) === 0) return world.gather(name, biomass, await world.left(biomass), revision)
    return world.transfer(name, { direction: random(2) ? 'store' : 'take', itemId: random(2) ? 'mineral' : 'biomass',
      count: 1 + random(2), carriedRevision: revision, storedRevision: stored })
  }
  let settled = 0
  for (let round = 0; round < 40; round++) {
    const results = await Promise.allSettled([act('a'), act('b')])
    settled += results.filter(({ status }) => status === 'fulfilled').length
  }
  assert.ok(settled > 20)
  assert.deepEqual(await Promise.all(['mineral', 'biomass'].map(world.total)), before)
})

test('a character gets one tool ever, as soon as it has room for it', async t => {
  const world = await custody(t, { a: {}, b: { mineral: 10 }, c: tool })
  const issue = name => world.transact(session => world.items.issueTool(binding(name), session))
  const leave = (name, items, more) => world.transact(async session =>
    world.items.rearrange(binding(name), (await world.held(name)).revision, session, () => ({ inventory: inventory(items), ...more })))
  await Promise.all([issue('a'), issue('a')])
  const { revision, inventory: { items } } = await world.held('a')
  assert.deepEqual([items, revision], [tool, 1])
  await leave('a', {})
  await issue('a')
  assert.deepEqual((await world.held('a')).inventory.items, {})

  // A full load keeps the tool owed. Nothing else about the character changes.
  const full = await world.held('b')
  await issue('b')
  assert.deepEqual(await world.held('b'), full)
  await leave('b', { mineral: 9 }, { toolUpgrades: ['learned'] })
  await issue('b')
  assert.deepEqual([(await world.held('b')).inventory.items, (await world.held('b')).toolUpgrades], [{ mineral: 9, ...tool }, ['learned']])

  // A tool that somebody else gave away counts as any other item.
  await issue('c')
  assert.equal((await world.held('c')).inventory.items['gathering-tool'], 2)
})
