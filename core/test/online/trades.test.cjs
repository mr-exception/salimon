const assert = require('node:assert/strict')
const { test } = require('node:test')
const { decide, endTrade, keepTrades, overfullAfter, partners, putTrade, settleTrade, tradeOf } = require('../../dist/online/trades')
const { openItemCustody } = require('../../dist/ship/item-custody')
const { shipTransaction } = require('../../dist/ship/ship-custody')
const { criticalOperations, migrateCriticalOperations } = require('../../dist/simulation/critical-operations')
const { freshSurvival } = require('../../dist/survival/survival')
const { fixture } = require('../characters/fixture.cjs')

const regionId = 'zone', fence = 3
const at = (x, value = {}) => ({ version: 1, kind: 'planet-fixed', regionId, supportId: 'planet', position: [x, 0, 0], ...value })
const person = (runId, x, value = {}) => ({ runId, accountId: 'account-' + runId, actorId: 'actor-' + runId, sessionId: 's', connectionId: 'c', presenceRevision: 0, fence, frame: at(x), ownedShipId: 'ship-of-' + runId, ...value })
const suit = { id: 'gear:0:suit', definitionId: 'suit:basic', remaining: '1000/1', location: { kind: 'inventory' } }
const load = (items = {}, instances) => ({ capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items, ...(instances && { equipment: { version: 1, generation: 0, instances } }) })
const loads = { a: load({ mineral: 5 }), b: load({ biomass: 4 }, [suit]), c: load({ mineral: 1 }) }
const start = (people = [person('a', 0), person('b', 1.8), person('c', 1)]) => ({ avatars: Object.fromEntries(people.map(entry => [entry.runId, entry])),
  cargo: Object.fromEntries(Object.entries(loads).map(([runId, inventory]) => [runId, { revision: 0, inventory }])), trades: {}, tradeEnds: {} })
const items = (items = {}, gear = []) => ({ items, gear })

/** Requests against a world that shows every outcome. */
function table(world = start()) {
  let ids = 0
  const request = (runId, intent) => {
    const step = decide(world, fence, runId, intent, () => 'trade-' + ++ids)
    if (step.trade) world = { ...world, ...putTrade(world, step.trade) }
    if (step.ended) world = { ...world, ...endTrade(world, step.ended, 'ended') }
    return step
  }
  const trade = () => tradeOf(world, 'a')
  const terms = () => ({ tradeId: trade().tradeId, tradeRevision: String(trade().revision) })
  return { request, trade, terms, world: () => world, change: value => { world = keepTrades({ ...world, ...value }, fence) },
    open() { request('a', { kind: 'invite-trade', characterId: 'b' }); request('b', { kind: 'accept-trade', tradeId: trade().tradeId }) },
    offer: (runId, offered) => request(runId, { kind: 'offer-trade', ...terms(), ...offered }), confirm: (runId, seen = terms()) => request(runId, { kind: 'confirm-trade', ...seen }) }
}

test('a trade needs an invitation, an answer and two confirmations of exactly the same terms', () => {
  const { request, trade, terms, world, offer, confirm } = table()
  assert.deepEqual(partners(world(), fence, world().avatars.a), ['b', 'c'])
  for (const characterId of ['a', 'nobody', '__proto__']) assert.throws(() => request('a', { kind: 'invite-trade', characterId }), /reach/)
  request('a', { kind: 'invite-trade', characterId: 'b' })
  const { tradeId } = trade()
  // One trade for each character, and nobody else has a say in it.
  assert.throws(() => request('c', { kind: 'invite-trade', characterId: 'b' }), /already trades/)
  assert.throws(() => request('b', { kind: 'invite-trade', characterId: 'c' }), /already trades/)
  for (const kind of ['accept-trade', 'cancel-trade']) assert.throws(() => request('c', { kind, tradeId }), /ended/)
  assert.throws(() => request('a', { kind: 'accept-trade', tradeId }), /Nothing to accept/)
  assert.throws(() => offer('a', items({ mineral: 1 })), /not accepted/)
  assert.throws(() => confirm('a'), /not accepted/)
  request('b', { kind: 'accept-trade', tradeId })
  assert.throws(() => request('b', { kind: 'accept-trade', tradeId }), /Nothing to accept/)

  assert.throws(() => confirm('a'), /Nothing is offered/)
  for (const wrong of [items({ mineral: 6 }), items({ mineral: 0 }), items({ biomass: 1 }), items({}, [suit.id]), items({ gold: 1 })]) assert.throws(() => offer('a', wrong), JSON.stringify(wrong))
  assert.throws(() => offer('b', items({}, [suit.id, suit.id])))
  assert.throws(() => request('c', { kind: 'offer-trade', ...terms(), ...items({ mineral: 1 }) }), /ended/)
  offer('a', items({ mineral: 2 }))
  const stale = terms()
  confirm('a')
  assert.deepEqual(trade().confirmed, ['a'])
  // The other one changes its side: the first confirmation is void, and the old terms cannot be confirmed any more.
  offer('b', items({ biomass: 1 }, [suit.id]))
  assert.deepEqual([trade().confirmed, trade().offers], [[], [items({ mineral: 2 }), items({ biomass: 1 }, [suit.id])]])
  assert.throws(() => confirm('b', stale), /terms changed/)
  assert.throws(() => request('a', { kind: 'offer-trade', ...stale, ...items() }), /terms changed/)
  confirm('b')
  // Confirming twice is still one confirmation.
  assert.ok('trade' in confirm('b'))
  assert.deepEqual(trade().confirmed, ['b'])
  assert.deepEqual(confirm('a').agreed.confirmed, ['b', 'a'])
  request('b', { kind: 'cancel-trade', tradeId })
  assert.throws(() => confirm('a', { tradeId, tradeRevision: '3' }), /ended/)
  assert.deepEqual([world().trades, world().tradeEnds.a, world().tradeEnds.b, world().tradeEnds.c], [{}, { tradeId, outcome: 'ended' }, { tradeId, outcome: 'ended' }, undefined])
  // An outcome that was decided before the end does not bring the trade back.
  assert.deepEqual(putTrade(world(), { tradeId, revision: 3, between: ['a', 'b'] }).trades, {})
  request('b', { kind: 'invite-trade', characterId: 'a' })
  assert.deepEqual(world().tradeEnds, {})
})

test('a trade ends as soon as its characters are not together any more', () => {
  const tired = { vitals: { ...freshSurvival(), fatigue: 0 } }
  for (const [name, value] of Object.entries({ away: { frame: at(4) }, aboard: { frame: at(1.8, { kind: 'ship-local', supportId: 'scout' }) }, seated: { seated: true },
    disconnected: { grace: { expiresAtTick: '9' } }, withdrawn: { fence: 0 }, tired })) {
    for (const runId of ['a', 'b']) {
      const { open, change, world, trade } = table()
      open()
      change({})
      assert.ok(trade())
      change({ avatars: { ...world().avatars, [runId]: { ...world().avatars[runId], ...value } } })
      assert.deepEqual([world().trades, world().tradeEnds[runId === 'a' ? 'b' : 'a'].outcome], [{}, 'ended'], name)
      assert.throws(() => decide(world(), fence, 'a', { kind: 'invite-trade', characterId: 'b' }, () => 'x'), /reach/, name)
    }
  }
  const { open, change, world } = table(), { b, ...left } = start().avatars
  open()
  change({ avatars: left })
  assert.deepEqual(world().trades, {})
  // Walking around within reach keeps it, and somebody else who leaves does not matter.
  const near = table()
  near.open()
  near.change({ avatars: { a: person('a', .5), b: person('b', 1) } })
  assert.ok(near.trade())
})

test('a changed load takes back both confirmations and what is gone, and a load that would be too full cannot be confirmed', () => {
  const { open, offer, confirm, change, world, trade, terms } = table()
  open()
  offer('a', items({ mineral: 4 }))
  offer('b', items({ biomass: 3 }, [suit.id]))
  confirm('a')
  const seen = terms(), carried = (runId, inventory, revision) => change({ cargo: { ...world().cargo, [runId]: { revision, inventory } } })
  // Terms and loads have to match at the same moment.
  assert.throws(() => decide({ ...world(), cargo: { ...world().cargo, b: { ...world().cargo.b, revision: 1 } } }, fence, 'b', { kind: 'confirm-trade', ...seen }, () => ''), /terms changed/)
  carried('b', load({ biomass: 2 }, [{ ...suit, location: { kind: 'equipped' } }]), 1)
  assert.deepEqual([trade().confirmed, trade().offers], [[], [items({ mineral: 4 }), items({ biomass: 2 })]])
  assert.throws(() => confirm('a', seen), /terms changed/)
  confirm('a')
  // Getting more changes no offer, but the other one has to look again.
  carried('a', load({ mineral: 9 }), 1)
  assert.deepEqual([trade().confirmed, trade().offers[0]], [[], items({ mineral: 4 })])
  carried('b', load({ biomass: 19 }), 2)
  assert.deepEqual(overfullAfter(world(), trade()), [false, true])
  assert.throws(() => confirm('b'), /carry/)
  offer('b', items({ biomass: 8 }))
  assert.deepEqual(overfullAfter(world(), trade()), [false, false])
  confirm('b')
  assert.ok(confirm('a').agreed)
})

test('an agreed trade or gift settles once, and competing or interrupted requests leave one outcome', async t => {
  const { db } = await fixture(t)
  await db.collection('characters').insertMany(Object.entries(loads).map(([name, inventory]) => ({ _id: name, actorId: 'actor-' + name, status: 'alive', version: 1, accountId: name,
    carried: { regionId, shipId: 'ship-of-' + name, revision: 0, inventory } })))
  await migrateCriticalOperations(db)
  const custody = openItemCustody(db), operations = criticalOperations(db)
  const transact = work => db.client.withSession(session => session.withTransaction(() => work(session), shipTransaction))
  await transact(session => operations.initialize(regionId, session))
  const binding = name => ({ characterId: name, actorId: 'actor-' + name, regionId, shipId: 'ship-of-' + name })
  const held = async () => Object.fromEntries((await db.collection('characters').find().toArray()).map(({ _id, carried: { revision, inventory } }) => [_id, { revision, inventory }]))
  const settle = (trade, operationId, fail) => transact(session => operations.settle(regionId, '1', { scope: trade.confirmed.at(-1), operationId, intentDigest: 'a'.repeat(64) }, session, async () => {
    const [one] = await settleTrade(custody, trade, trade.between.map(binding), session)
    if (fail) throw Error('Core died')
    return { kind: 'committed', receipt: JSON.stringify(one), recovery: '{}' }
  }))
  const { open, offer, confirm, change, trade, request, world } = table()
  open()
  offer('a', items({ mineral: 4 }))
  offer('b', items({ biomass: 4 }, [suit.id]))
  confirm('b')
  assert.throws(() => settleTrade(custody, trade(), ['a', 'b'].map(binding)), /Both have to confirm/)
  const { agreed } = confirm('a'), before = await held()
  assert.throws(() => settleTrade(custody, agreed, ['b', 'a'].map(binding)), /Both have to confirm/)
  await assert.rejects(settle(agreed, 'first', true), /Core died/)
  assert.deepEqual(await held(), before)
  const [first, again] = [await settle(agreed, 'first'), await settle(agreed, 'first')]
  assert.equal(again.receipt, first.receipt)
  // The same terms under another operation find changed loads.
  await assert.rejects(settle(agreed, 'second'), /Stale/)
  const after = await held()
  assert.deepEqual([after.a, after.b, after.c], [{ revision: 1, inventory: { ...load({ mineral: 1, biomass: 4 }), equipment: { version: 1, generation: 0, instances: [suit] } } },
    { revision: 1, inventory: load({ mineral: 4 }, []) }, before.c])

  // A gift races another request for the same load. Whoever is first wins, and nothing is half done.
  request('b', { kind: 'cancel-trade', tradeId: trade().tradeId })
  change({ cargo: after })
  open()
  offer('b', items({ mineral: 4 }))
  confirm('a')
  const gift = confirm('b').agreed, taken = { items: { mineral: 1 }, gear: [] }
  const race = await Promise.allSettled([settle(gift, 'gift'), transact(session => custody.exchange([{ binding: binding('b'), carriedRevision: 1, offer: taken },
    { binding: binding('c'), carriedRevision: 0, offer: { items: {}, gear: [] } }], session))])
  assert.deepEqual(race.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
  const last = await held(), minerals = Object.values(last).reduce((sum, { inventory }) => sum + (inventory.items.mineral ?? 0), 0)
  assert.equal(minerals, 6)
  assert.equal(last.a.inventory.items.mineral, race[0].status === 'fulfilled' ? 5 : 1)
})
