const assert = require('node:assert/strict')
const { test } = require('node:test')
const { equipmentMass } = require('../../dist/crafting/equipment')
const { exchange, overfull } = require('../../dist/crafting/exchange')
const { openItemCustody } = require('../../dist/ship/item-custody')
const { shipTransaction } = require('../../dist/ship/ship-custody')
const { criticalOperations, migrateCriticalOperations, OperationRejected } = require('../../dist/simulation/critical-operations')
const { fixture } = require('../characters/fixture.cjs')

const regionId = 'zone'
const suit = (id, location = { kind: 'inventory' }) => ({ id: 'gear:0:' + id, definitionId: 'suit:basic', remaining: '1999/2', location })
const protection = (id, location = { kind: 'inventory' }) => ({ id: 'gear:0:' + id, definitionId: 'module:poison:t1', remaining: '7/3', location })
const load = (items = {}, instances) => ({ capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items, ...(instances && { equipment: { version: 1, generation: 0, instances } }) })
const offer = (items = {}, gear = []) => ({ items, gear: gear.map(id => 'gear:0:' + id) })

test('an exchange moves counts and gear with its modules, and only the final loads have to fit', () => {
  const kit = [suit('worn', { kind: 'equipped' }), protection('worn-part', { kind: 'installed', suitId: 'gear:0:worn', slot: 0 })]
  const spare = [suit('spare'), protection('part', { kind: 'installed', suitId: 'gear:0:spare', slot: 1 })]
  const [a, b] = [load({ mineral: 3 }, [...kit, ...spare]), load({ biomass: 4 }, [protection('loose')])]
  const [left, right] = exchange([a, b], [offer({ mineral: 2 }, ['spare']), offer({ biomass: 4 }, ['loose'])])
  assert.deepEqual([left.items, right.items], [{ mineral: 1, biomass: 4 }, { mineral: 2 }])
  assert.deepEqual([left.equipment.instances, right.equipment.instances], [[...kit, protection('loose')], spare])
  const mass = loads => loads.reduce((sum, { items, equipment }) => sum + 1000 * (items.mineral ?? 0) + 500 * (items.biomass ?? 0) + (({ carriedGrams, equippedGrams }) => carriedGrams + equippedGrams)(equipmentMass(equipment)), 0)
  assert.equal(mass([left, right]), mass([a, b]))
  // Nothing of the original loads changed.
  assert.deepEqual([a.items, b.items], [{ mineral: 3 }, { biomass: 4 }])

  // Two full characters swap everything.
  const full = [load({ mineral: 10 }), load({ biomass: 20 })]
  const swapped = exchange(full, [offer({ mineral: 10 }), offer({ biomass: 20 })])
  assert.deepEqual(swapped.map(({ items }) => items), [{ biomass: 20 }, { mineral: 10 }])
  assert.deepEqual(swapped.map(overfull), [false, false])
  assert.deepEqual(exchange(full, [offer({ mineral: 1 }), offer()]).map(overfull), [false, true])
  assert.equal(overfull({ ...load({ mineral: 6 }), capacitySlots: 1 }), true)

  const refused = [offer({ mineral: 4 }), offer({ mineral: 0 }), offer({ mineral: -1 }), offer({ mineral: .5 }), offer({ mineral: '1' }), offer({ biomass: 1 }), offer({ gold: 1 }), offer({ constructor: 1 }),
    offer({}, ['worn']), offer({}, ['worn-part']), offer({}, ['part']), offer({}, ['loose']), offer({}, ['spare', 'spare'])]
  for (const wrong of refused) assert.throws(() => exchange([a, b], [wrong, offer()]), JSON.stringify(wrong))
})

async function custody(t, people) {
  const { db } = await fixture(t)
  await db.collection('characters').insertMany(Object.entries(people).map(([name, inventory]) => ({ _id: name, actorId: 'actor-' + name, status: 'alive', version: 1, accountId: name,
    carried: { regionId, shipId: 'ship-of-' + name, revision: 0, inventory, ...(name === 'a' && { toolUpgrades: ['tool-v1'] }) } })))
  const items = openItemCustody(db)
  const transact = work => db.client.withSession(session => session.withTransaction(() => work(session), shipTransaction))
  const held = async name => (await db.collection('characters').findOne({ _id: name })).carried
  const side = (name, offered = offer(), carriedRevision = 0) => ({ binding: { characterId: name, actorId: 'actor-' + name, regionId, shipId: 'ship-of-' + name }, carriedRevision, offer: offered })
  const swap = (a, b) => transact(session => items.exchange([a, b], session))
  return { db, items, transact, held, side, swap }
}

test('an exchange or a gift changes both loads in one transaction, or neither', async t => {
  const { held, side, swap, transact, items } = await custody(t, { a: load({ mineral: 10 }), b: load({ biomass: 20 }), c: load({}, [suit('spare'), protection('part', { kind: 'installed', suitId: 'gear:0:spare', slot: 0 })]) })
  const both = async () => [await held('a'), await held('b')], before = await both()
  for (const [a, b, wanted] of [
    [side('a', offer({ mineral: 1 })), side('b'), OperationRejected], [side('a', offer({ mineral: 11 })), side('b', offer({ biomass: 20 })), OperationRejected],
    [side('a', offer({}, ['spare'])), side('b'), OperationRejected], [side('a'), side('b'), /Nothing is offered/],
    [side('a', offer({ mineral: 10 }), 1), side('b', offer({ biomass: 20 })), /Stale/], [side('a', offer({ mineral: 10 })), side('b', offer({ biomass: 20 }), 1), /Stale/],
    [side('a', offer({ mineral: 1 })), side('a'), /two characters/], [side('a', offer({ mineral: 1 })), side('nobody'), /missing/]]) {
    await assert.rejects(swap(a, b), wanted)
  }
  await assert.rejects(transact(async session => {
    await items.exchange([side('a', offer({ mineral: 10 })), side('b', offer({ biomass: 20 }))], session)
    throw Error('Lost before commit')
  }), /Lost before commit/)
  assert.deepEqual(await both(), before)

  const [a, b] = await swap(side('a', offer({ mineral: 10 })), side('b', offer({ biomass: 20 })))
  // Upgrades belong to the character and stay.
  assert.deepEqual(a, { revision: 1, inventory: load({ biomass: 20 }), toolUpgrades: ['tool-v1'] })
  assert.deepEqual(b, { revision: 1, inventory: load({ mineral: 10 }) })
  assert.deepEqual((await both()).map(({ revision, inventory }) => ({ revision, inventory })), [a, b].map(({ revision, inventory }) => ({ revision, inventory })))
  await assert.rejects(swap(side('a', offer({ mineral: 10 })), side('b', offer({ biomass: 20 }))), /Stale/)

  // A gift needs nothing in return. It needs room.
  await assert.rejects(swap(side('c', offer({}, ['spare'])), side('b', offer(), 1)), OperationRejected)
  await swap(side('b', offer({ mineral: 4 }), 1), side('c'))
  await swap(side('c', offer({}, ['spare']), 1), side('b', offer(), 2))
  assert.deepEqual((await held('b')).inventory.equipment.instances, [suit('spare'), protection('part', { kind: 'installed', suitId: 'gear:0:spare', slot: 0 })])
  assert.deepEqual([(await held('c')).inventory.items, (await held('c')).inventory.equipment.instances], [{ mineral: 4 }, []])
})

test('exchanges that compete for the same load settle once, and a repeated operation reports its first outcome', async t => {
  const { db, held, side, swap, transact, items } = await custody(t, { a: load({ mineral: 5 }), b: load({ biomass: 5 }), c: load({ biomass: 5 }) })
  const race = await Promise.allSettled(['b', 'c'].map(name => swap(side('a', offer({ mineral: 5 })), side(name, offer({ biomass: 5 })))))
  assert.deepEqual(race.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
  const total = async id => (await Promise.all(['a', 'b', 'c'].map(held))).reduce((sum, { inventory }) => sum + (inventory.items[id] ?? 0), 0)
  assert.deepEqual([await total('mineral'), await total('biomass')], [5, 10])

  await migrateCriticalOperations(db)
  const operations = criticalOperations(db)
  await transact(session => operations.initialize(regionId, session))
  const identity = { scope: 'a', operationId: 'trade-1', intentDigest: 'a'.repeat(64) }
  let runs = 0
  const giver = race[0].status === 'fulfilled' ? 'b' : 'c'
  const settle = (fail = false) => transact(session => operations.settle(regionId, '1', identity, session, async () => {
    runs++
    const [given] = await items.exchange([side(giver, offer({ mineral: 2 }), 1), side('a', offer(), 1)], session)
    if (fail) throw Error('Core died')
    return { kind: 'committed', receipt: JSON.stringify(given), recovery: '{}' }
  }))
  await assert.rejects(settle(true), /Core died/)
  const first = await settle(), again = await settle()
  assert.equal(again.receipt, first.receipt)
  assert.equal(runs, 2)
  assert.deepEqual([(await held('a')).inventory.items.mineral, (await held(giver)).inventory.items.mineral], [2, 3])
})
