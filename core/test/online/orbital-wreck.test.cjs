const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { act } = require('./cargo-fixture.cjs')
const { crew, entity, frameOf, gap, plan, start, status, walkTo } = require('./crew-fixture.cjs')

const dayS = 86_400, units = ['gear:0:unit-a', 'gear:0:unit-b'], wreckId = 'wreck:orbital-0', left = 'gear:0:left-behind'

test('a pilot meets, stops, boards and empties the wreck in orbit through restarts, and its time ends only once nobody is there', { timeout: 240_000 }, async t => {
  const { world, people, restart, elapse, ready } = await crew(t, ['Salvager', 'Friend']), [salvager, friend] = people
  const { shipId } = salvager, storeId = 'cargo:' + shipId
  const wreck = () => entity(salvager.client, wreckId), beside = () => salvager.client.last().self.ship.stabilizers.beside
  const contact = ({ client } = salvager) => client.last().entities.find(({ contact }) => contact?.as === 'wreck')
  const record = () => world.collection('wreck_custody').findOne({ _id: wreckId })
  const stored = async () => ((await world.collection('ship_custody').findOne({ shipId })).state.stores[storeId].equipment?.instances ?? []).map(({ id }) => id).sort()
  const cockpit = action => act(salvager.client, action, shipId + ':cockpit')
  async function settle(intent, operationId) {
    const answer = await salvager.client.ask({ ...intent, shipRevision: salvager.client.last().self.ship.revision }, operationId)
    if (answer.status === 'accepted') await salvager.client.see(({ self }) => self.ship.revision === answer.result.shipRevision)
    return answer
  }
  const send = (gearId, mount) => settle({ kind: 'send-stabilizer', gearId, mount }), take = gearId => settle({ kind: 'take-stabilizer', gearId })

  // One wreck and its cargo are there from the start. Every scanner shows how it moves, from any distance.
  await elapse(6)
  assert.equal(await world.collection('wreck_custody').countDocuments(), 1)
  for (const person of people) await person.client.see(() => contact(person)?.contact.velocity)
  const before = await record(), equipment = instances => ({ version: 1, generation: 0, instances })
  const unit = id => ({ id, definitionId: 'stabilizer:basic', remaining: '1000/1', location: { kind: 'inventory' } })
  await restart(0, { async meanwhile() {
    await world.collection('ship_custody').updateOne({ shipId }, { $set: { [`state.stores.${storeId}.equipment`]: equipment(units.map(unit)) } })
    // Someone else left a unit on the wreck.
    await world.collection('wreck_custody').updateOne({ _id: wreckId }, { $set: { stabilizers: [{ gear: unit(left), mount: 'aft-port', originId: friend.shipId }] } })
  }, edit: chunks => chunks.map(chunk => {
    if (chunk.kind !== 'ships') return chunk
    const { wrecks: [orbiting], ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, wrecks: [{ ...orbiting, units: [{ id: left, mount: 'aft-port', originId: friend.shipId, remaining: '1000/1' }] }] })).toString('base64') }
  }) })
  const up = await start(salvager, 'takeoff')
  assert.equal(up.status, 'accepted')
  await restart(up.result.seconds + 5)
  await elapse(6)
  assert.equal(status(salvager), 'orbit')

  await salvager.client.see(() => contact())
  const forecast = await plan(salvager, 'meeting', contact().id)
  assert.equal(forecast.result.kind, 'flight-forecast', JSON.stringify(forecast))
  const meeting = await start(salvager, 'meeting', contact().id)
  await restart(meeting.result.seconds + 20)
  await elapse(60)
  await salvager.client.see(() => status(salvager) === 'holding' && Math.abs(gap(salvager, salvager, { shipId: wreckId }) - 50) < .5)
  assert.equal(status(salvager), 'holding')
  const turnOf = ({ flight: { spin = [0] } }) => Math.hypot(...spin) * 180 / Math.PI
  assert.deepEqual([wreck().kind, wreck().wreck, wreck().flight.status], ['object', true, 'orbit'])
  // A tumbling hull turns faster at some times than at others.
  assert.ok(turnOf(wreck()) > .8 && turnOf(wreck()) < 3.2, String(turnOf(wreck())))
  assert.equal((await plan(salvager, 'docking')).result.reason, 'turning')

  // Nobody has to allow anything. What someone left there is anybody's, but only its own ship can run it.
  assert.deepEqual([beside().shipId, beside().allowed, beside().hull.map(({ id, own }) => [id, own])], [wreckId, true, [[left, false]]])
  assert.equal((await cockpit('stabilizers-stop')).status, 'rejected')
  assert.equal((await send(units[0], 'aft-port')).status, 'rejected')
  assert.equal((await send(units[0], 'bow-port')).status, 'accepted')
  assert.deepEqual([(await record()).stabilizers.map(({ gear: { id }, originId }) => [id, originId]), await stored()], [[[left, friend.shipId], [units[0], shipId]], [units[1]]])
  assert.equal((await cockpit('stabilizers-stop')).status, 'accepted')
  await elapse(20)
  await salvager.client.see(() => beside().hull.some(({ id, remaining }) => id === units[0] && remaining !== '1000/1'))
  assert.equal((await cockpit('stabilizers-idle')).status, 'accepted')
  await salvager.client.see(() => !beside().program)
  const kept = turnOf(wreck())
  await restart(20)
  assert.ok(turnOf(wreck()) > kept / 2 && turnOf(wreck()) < kept * 2 && kept > .1, `${kept} ${turnOf(wreck())}`)
  assert.equal(beside().hull.length, 2)
  assert.equal((await cockpit('stabilizers-stop')).status, 'accepted')
  await elapse(160)
  await salvager.client.see(() => wreck().flight.spin === undefined)
  const { remaining } = beside().hull.find(({ id }) => id === units[0])
  assert.notEqual(remaining, '1000/1')
  assert.equal((await take(left)).status, 'accepted')
  assert.equal((await take(units[0])).status, 'accepted')
  assert.equal((await take(units[0])).status, 'rejected')
  assert.deepEqual([(await record()).stabilizers, await stored()], [undefined, [left, ...units]])

  // It has no door, so only the one of the Scout opens.
  const docking = await start(salvager, 'docking')
  assert.equal(docking.status, 'accepted')
  await restart(docking.result.seconds + 20)
  assert.deepEqual([status(salvager), wreck().flight.status, wreck().flight.dockedTo], ['docked', 'docked', shipId])
  assert.equal((await cockpit('stand')).status, 'accepted')
  await walkTo(salvager, 'ship:' + shipId, [0, 4.8])
  assert.equal((await act(salvager.client, 'open', wreckId + ':entry')).status, 'rejected')
  assert.equal((await act(salvager.client, 'open', shipId + ':entry')).status, 'accepted')
  await walkTo(salvager, 'wreck:' + wreckId, [.7, 4.25])
  const lying = () => salvager.client.last().self.loot?.[0], carried = () => salvager.client.last().self.cargo
  await restart(30, { seated: () => false })
  assert.equal(frameOf(salvager), 'wreck:' + wreckId)
  await salvager.client.see(lying)
  assert.deepEqual([lying().items, lying().gear.map(({ definitionId }) => definitionId)], [{ mineral: 30, biomass: 10 }, ['module:temperature:t2']])
  const takeLoot = async (item, operationId) => {
    const answer = await salvager.client.ask({ lootId: lying().id, lootRevision: lying().revision, carriedRevision: carried().revision, ...item }, operationId)
    if (answer.status === 'accepted') await salvager.client.see(() => carried().revision === answer.result.carriedRevision)
    return answer
  }
  const module = { kind: 'take-loot-gear', gearId: lying().gear[0].id }
  assert.equal((await takeLoot(module)).status, 'accepted')
  assert.equal((await takeLoot({ kind: 'take-loot', itemId: 'mineral', count: 5 }, randomUUID())).status, 'accepted')
  await salvager.client.see(() => lying().items.mineral === 25)

  // Its opening has no door, so nobody may stand in it when the Scout leaves.
  assert.equal(frameOf(salvager), 'wreck:' + wreckId)
  await walkTo(salvager, 'ship:' + shipId, [0, 4.8])
  assert.equal((await act(salvager.client, 'close', shipId + ':entry')).status, 'accepted')
  await walkTo(salvager, 'ship:' + shipId, [.9, -3.6])
  assert.equal((await cockpit('sit')).status, 'accepted')
  await salvager.client.see(({ self }) => self.ship)
  const parting = await start(salvager, 'undocking')
  assert.equal(parting.status, 'accepted')
  await restart(parting.result.seconds + 20)
  assert.deepEqual([status(salvager), wreck().flight.status], ['holding', 'orbit'])

  // Docked again and left alone, neither the Scout nor its absent pilot keeps the wreck. What remains in it is worth 7 days.
  assert.equal((await start(salvager, 'docking')).status, 'accepted')
  await restart(400)
  assert.equal(status(salvager), 'docked')
  await restart(6 * dayS, { entering: [friend], seated: () => false })
  await elapse(6)
  assert.equal((await record()).expiry, undefined)
  await restart(dayS, { entering: [friend], seated: () => false })
  await elapse(6)
  const { expiry, ...ended } = await record()
  assert.deepEqual([ended, expiry.valuation.grade], [before, 'uncommon'])
  assert.equal(await world.collection('wreck_custody').countDocuments(), 1)
  // The next period brings another one, and the Scout drifts on alone.
  await restart(7 * dayS, { entering: [friend], seated: () => false })
  await elapse(6)
  assert.deepEqual((await world.collection('wreck_custody').find({ expiry: { $exists: false } }).toArray()).map(({ _id }) => _id), ['wreck:orbital-1'])
  await restart(5)
  assert.equal(status(salvager), 'orbit')
  assert.equal(entity(salvager.client, wreckId), undefined)
  assert.equal(ready(), true)
})
