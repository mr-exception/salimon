const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { beside, mineral, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { briefLease, connect, database, entryPoint, online, settings, until } = require('./fixture.cjs')

const spare = { id: 'gear:0:spare', definitionId: 'suit:basic', remaining: '900/1', location: { kind: 'inventory' } }
const inside = { id: 'gear:0:inside', definitionId: 'module:poison:t1', remaining: '800/1', location: { kind: 'installed', suitId: spare.id, slot: 0 } }
const self = ({ client }) => client.last().self
const nothing = { items: {}, confirmed: false, overfull: false }
const rejected = async (person, intent) => assert.equal((await person.client.ask(intent)).status, 'rejected', JSON.stringify(intent))
const accepted = async (person, intent, id) => {
  const { status, result } = await person.client.ask(intent, id)
  assert.equal(status, 'accepted', JSON.stringify(intent))
  return result
}
/** A request about the terms that this person sees. */
const terms = (person, kind, offer = {}) => ({ kind, tradeId: self(person).trade.tradeId, tradeRevision: self(person).trade.revision, ...offer })
const offering = (items, gear = []) => ({ items, gear })
const sees = (person, check) => person.client.see(({ self }) => self?.cargo && check(self))

async function enter(...people) {
  for (const { client } of people) await client.ask({ kind: 'enter' })
  for (const person of people) await sees(person, () => true)
}
async function open(one, other) {
  await sees(one, ({ partners }) => partners?.includes(other.runId))
  const { tradeId } = await accepted(one, { kind: 'invite-trade', characterId: other.runId })
  await sees(other, ({ trade }) => trade?.state === 'invited')
  await accepted(other, { kind: 'accept-trade', tradeId })
  for (const person of [one, other]) await sees(person, ({ trade }) => trade?.state === 'open')
  return tradeId
}
/** Make an offer and wait until both see it. */
async function offer(one, other, what) {
  const { tradeRevision } = await accepted(one, terms(one, 'offer-trade', what))
  for (const person of [one, other]) await sees(person, ({ trade }) => trade?.revision === tradeRevision)
}
const place = async (world, person, metres, items, gear = []) => {
  await prepare(world, person, await beside(mineral, metres), items)
  const { carried: { inventory: { equipment } } } = await run(world, person.runId)
  if (gear.length) await world.db.collection('characters').updateOne({ _id: person.runId }, { $set: { 'carried.inventory.equipment.instances': [...equipment.instances, ...gear] } })
}

test('two players trade in reach of each other, and a third one learns nothing of it', { timeout: 60_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const [anna, ben, carl] = await Promise.all(['Anna', 'Ben', 'Carl'].map(async name => newCharacter(core, await world.account(name))))
  await place(world, anna, 1, { mineral: 3 }, [spare, inside])
  await place(world, ben, 2, { biomass: 4 })
  await place(world, carl, 1.5, { mineral: 1 })
  await enter(anna, ben, carl)

  await sees(anna, ({ partners }) => partners?.length === 2)
  await rejected(anna, { kind: 'invite-trade', characterId: 'nobody' })
  const { tradeId } = await accepted(anna, { kind: 'invite-trade', characterId: ben.runId }, 'invite-1')
  // Asked again, it is the same invitation.
  assert.equal((await accepted(anna, { kind: 'invite-trade', characterId: ben.runId }, 'invite-1')).tradeId, tradeId)
  await sees(ben, ({ trade }) => trade)
  await sees(anna, ({ trade }) => trade)
  assert.deepEqual(self(ben).trade, { tradeId, revision: '0', characterId: anna.runId, state: 'invited', own: nothing, other: nothing })
  assert.equal(self(anna).trade.state, 'inviting')
  await rejected(carl, { kind: 'invite-trade', characterId: ben.runId })
  await rejected(carl, { kind: 'accept-trade', tradeId })
  await rejected(carl, { kind: 'cancel-trade', tradeId })
  await accepted(ben, { kind: 'accept-trade', tradeId })
  for (const person of [anna, ben]) await sees(person, ({ trade }) => trade.state === 'open')

  for (const wrong of [offering({ mineral: 4 }), offering({ unknown: 1 }), offering({ ['__proto__']: 1 }), offering({ ['constructor']: 1 }), offering({}, [inside.id]), offering({}, ['gear:0:other'])]) {
    await rejected(anna, terms(anna, 'offer-trade', wrong))
  }
  // JSON can name a property that an object literal cannot.
  await rejected(anna, terms(anna, 'offer-trade', { items: JSON.parse('{"__proto__":1}'), gear: [] }))
  await rejected(anna, terms(anna, 'confirm-trade'))
  await offer(anna, ben, offering({ mineral: 2 }, [spare.id]))
  const seen = self(ben).trade
  assert.deepEqual([seen.other.items, seen.other.gear, seen.own], [{ mineral: 2 }, [spare, inside], nothing])
  await offer(ben, anna, offering({ biomass: 1 }))
  await rejected(anna, { ...terms(anna, 'confirm-trade'), tradeRevision: seen.revision })
  await accepted(anna, terms(anna, 'confirm-trade'))
  await sees(ben, ({ trade }) => trade.other.confirmed)
  // A new offer takes the confirmation back.
  await offer(ben, anna, offering({ biomass: 3 }))
  assert.equal(self(anna).trade.own.confirmed, false)
  // So does any other change of a load.
  const { revision } = self(ben).trade
  await accepted(anna, terms(anna, 'confirm-trade'))
  await accepted(ben, { kind: 'drop-items', itemId: 'biomass', count: 2, carriedRevision: self(ben).cargo.revision })
  for (const person of [anna, ben]) await sees(person, ({ trade }) => trade.revision !== revision)
  assert.deepEqual(self(anna).trade.other, { ...nothing, items: { biomass: 2 } })
  assert.equal(self(anna).trade.own.confirmed, false)

  const before = await Promise.all([anna, ben].map(async ({ runId }) => (await run(world, runId)).carried))
  assert.deepEqual(before.map(({ inventory: { items } }) => items), [{ mineral: 3 }, { biomass: 2 }])
  await accepted(ben, terms(ben, 'confirm-trade'))
  await sees(anna, ({ trade }) => trade.other.confirmed)
  const last = terms(anna, 'confirm-trade')
  const done = await accepted(anna, last, 'confirm-1')
  assert.deepEqual(done, { kind: 'traded', tradeId, carriedRevision: String(before[0].revision + 1) })
  for (const person of [anna, ben]) await sees(person, ({ trade, tradeEnd }) => !trade && tradeEnd)
  assert.deepEqual([self(anna).tradeEnd, self(ben).tradeEnd], [{ tradeId, outcome: 'completed' }, { tradeId, outcome: 'completed' }])
  assert.deepEqual([self(anna).cargo.items, self(ben).cargo.items], [{ mineral: 1, biomass: 2 }, { mineral: 2 }])
  const ids = ({ cargo: { gear } }) => gear.map(({ id }) => id)
  assert.ok([spare, inside].every(({ id }) => ids(self(ben)).includes(id) && !ids(self(anna)).includes(id)))
  assert.deepEqual(await accepted(anna, last, 'confirm-1'), done)
  await rejected(anna, last)
  assert.equal((await run(world, anna.runId)).carried.revision, before[0].revision + 1)

  // Nobody else was told about the trade.
  const heard = carl.client.messages.filter(({ kind }) => kind === 'snapshot')
  assert.ok(heard.length > 10)
  assert.ok(heard.every(message => !JSON.stringify(message).includes(tradeId) && !message.self?.trade && !message.self?.tradeEnd))

  // A gift needs both confirmations too, and a lost connection ends a trade.
  await open(ben, anna)
  assert.equal(self(ben).tradeEnd, undefined)
  await offer(ben, anna, offering({ mineral: 1 }))
  await accepted(ben, terms(ben, 'confirm-trade'))
  await sees(anna, ({ trade }) => trade.other.confirmed)
  anna.client.ws.terminate()
  await sees(ben, ({ tradeEnd }) => tradeEnd?.outcome === 'ended')
  anna.client = await core.connect(await anna.account.login())
  await enter(anna)
  await sees(anna, ({ trade, tradeEnd }) => !trade && tradeEnd?.outcome === 'ended')
  await open(anna, ben)
  // Walking away ends it as well.
  await ben.client.ask({ kind: 'move', x: 1, y: 0 })
  for (const person of [anna, ben]) await sees(person, ({ trade, tradeEnd }) => !trade && tradeEnd?.outcome === 'ended')
  assert.deepEqual((await run(world, anna.runId)).carried.inventory.items, { mineral: 1, biomass: 2 })
  assert.equal(core.simulation.ready(), true)

  assert.equal(await core.close(), undefined)
  core = await world.start()
  for (const person of [anna, ben]) person.client = await core.connect(await person.account.login())
  await enter(anna, ben)
  assert.deepEqual([self(anna).cargo.items, self(ben).cargo.items, self(anna).trade], [{ mineral: 1, biomass: 2 }, { mineral: 2 }, undefined])
  assert.deepEqual(await accepted(anna, last, 'confirm-1'), done)
})

test('killing Core around the last confirmation moves both offers or neither', { timeout: 120_000 }, async t => {
  const world = await database(t)
  const { port, start } = await entryPoint(world, { simulation: { ...settings.simulation, ...briefLease } })
  const core = { connect: token => connect(`ws://127.0.0.1:${port}${gameplayPath}`, token) }
  let server = await start()
  const [anna, ben] = await Promise.all(['Anna', 'Ben'].map(async name => newCharacter(core, await world.account(name))))
  await place(world, anna, 1, { mineral: 5 })
  await place(world, ben, 2, { biomass: 5 })
  const held = async ({ runId }) => (await run(world, runId)).carried
  let exchanged = 0
  for (const moment of ['sent', 'settling', 'committed']) {
    await enter(anna, ben)
    await open(anna, ben)
    await offer(anna, ben, offering({ mineral: 1 }))
    await offer(ben, anna, offering({ biomass: 1 }))
    await accepted(ben, terms(ben, 'confirm-trade'))
    await sees(anna, ({ trade }) => trade.other.confirmed)
    const last = terms(anna, 'confirm-trade'), operationId = randomUUID(), { revision } = await held(anna)
    void anna.client.ask(last, operationId).catch(() => {})
    if (moment === 'settling') await delay(15)
    if (moment === 'committed') await until(async () => (await held(anna)).revision > revision)
    assert.ok(server.child.kill('SIGKILL'))
    await server.exited
    await Promise.all([anna, ben].map(({ client }) => client.closed))
    await world.endAbandonedTransactions()
    await until(async () => (await world.db.collection('simulation_metadata').findOne({ _id: 'universe' })).expiresAt < new Date())
    server = await start()
    for (const person of [anna, ben]) person.client = await until(async () => core.connect(await person.account.login()).catch(() => null))
    await enter(anna, ben)
    const settled = (await held(anna)).revision > revision
    if (moment === 'committed') assert.ok(settled)
    exchanged += settled ? 1 : 0
    // The trade itself did not survive. Asking again reports the exchange that settled, or that there is none.
    for (let again = 0; again < 2; again++) assert.equal((await anna.client.ask(last, operationId)).status, settled ? 'accepted' : 'rejected')
    for (const person of [anna, ben]) assert.equal(self(person).trade, undefined)
    const [first, second] = [await held(anna), await held(ben)]
    const left = { mineral: 5 - exchanged, ...(exchanged && { biomass: exchanged }) }
    assert.deepEqual([first.inventory.items, first.revision], [left, exchanged])
    assert.deepEqual([second.inventory.items, second.revision], [{ biomass: 5 - exchanged, ...(exchanged && { mineral: exchanged }) }, exchanged])
    assert.deepEqual(self(anna).cargo.items, first.inventory.items)
  }
})
