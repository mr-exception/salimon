const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { decode, number } = require('../../dist/crafting/exact')
const { act } = require('./cargo-fixture.cjs')
const { contactOf, crew, entity, flying, start, status } = require('./crew-fixture.cjs')
const { editEntries } = require('./fixture.cjs')

const units = ['gear:0:unit-a', 'gear:0:unit-b'], storeOf = ({ shipId }) => 'cargo:' + shipId
const stabilizers = ({ client }) => client.last().self.ship.stabilizers
const cockpit = (person, action) => act(person.client, action, person.shipId + ':cockpit')
const points = ({ remaining }) => number(decode(remaining))
const record = (world, { shipId }) => world.db.collection('ship_custody').findOne({ shipId })
const gearIn = async (world, person) => ((await record(world, person)).state.stores[storeOf(person)].equipment?.instances ?? []).map(({ id }) => id).sort()
/** Ask against the ship that this pilot sees, and wait until the outcome shows. */
async function settle(person, intent) {
  const answer = await person.client.ask({ ...intent, shipRevision: person.client.last().self.ship.revision })
  if (answer.status === 'accepted') await person.client.see(({ self }) => self.ship.revision === answer.result.shipRevision)
  return answer
}
const send = (person, gearId, mount) => settle(person, { kind: 'send-stabilizer', gearId, mount })
const take = (person, gearId) => settle(person, { kind: 'take-stabilizer', gearId })

test('a pilot stops the turn of another Scout with stabilizers that its owner allowed, through restarts, and takes them back', { timeout: 180_000 }, async t => {
  const { world, people, restart, elapse, ready } = await crew(t, ['Helper', 'Turning']), [helper, turning] = people
  const spin = () => Math.hypot(...entity(helper.client, turning.shipId).flight.spin ?? [0]) * 180 / Math.PI
  await elapse(6)
  const up = await start(turning, 'takeoff')
  await elapse(60)
  await start(helper, 'takeoff')
  const equipment = { version: 1, generation: 0, instances: units.map(id => ({ id, definitionId: 'stabilizer:basic', remaining: '1000/1', location: { kind: 'inventory' } })) }
  await world.db.collection('ship_custody').updateOne({ shipId: helper.shipId }, { $set: { [`state.stores.${storeOf(helper)}.equipment`]: equipment } })
  await restart(up.result.seconds)
  await elapse(10)
  await helper.client.see(() => flying(helper.client).length)
  assert.equal((await send(helper, units[0], 'bow-port')).status, 'rejected')
  const meeting = await start(helper, 'meeting', contactOf(helper, turning))
  await restart(meeting.result.seconds + 20)
  // The other Scout turns by a degree each second, as if its energy had ended beside the station.
  await restart(5, { edit: editEntries('ships', ships => {
    const { flight } = ships.find(({ shipId }) => shipId === turning.shipId)
    const [x, y, z] = flight.heading, size = Math.hypot(x, y)
    flight.aft = [y / size, -x / size, 0]
    flight.spin = flight.heading.map(value => value * Math.PI / 180)
  }) })
  assert.equal(status(helper), 'holding')
  assert.ok(Math.abs(spin() - 1) < 1e-6)
  assert.equal((await start(helper, 'docking')).status, 'rejected')

  // Nothing is sent without consent, to a place that does not exist, or from an empty storage.
  assert.equal((await send(helper, units[0], 'bow-port')).status, 'rejected')
  assert.equal((await cockpit(turning, 'allow-stabilizers')).status, 'accepted')
  await helper.client.see(() => stabilizers(helper).beside.allowed)
  assert.equal((await send(helper, units[0], 'nose')).status, 'rejected')
  assert.equal((await send(turning, units[0], 'bow-port')).status, 'rejected')
  assert.equal((await cockpit(helper, 'stabilizers-stop')).status, 'rejected')

  assert.deepEqual(stabilizers(helper).stored, units.map(id => ({ id, remaining: '1000/1' })))
  // One receipt answers for one unit, however often it is asked for.
  const charge = helper.client.last().self.ship.chargeJ, operationId = randomUUID()
  const intent = { kind: 'send-stabilizer', gearId: units[0], mount: 'bow-port', shipRevision: helper.client.last().self.ship.revision }
  const sent = await helper.client.ask(intent, operationId)
  assert.deepEqual([sent.status, sent.result.kind, sent.result.mount], ['accepted', 'stabilizer-sent', 'bow-port'])
  assert.deepEqual((await helper.client.ask(intent, operationId)).result, sent.result)
  await helper.client.see(() => stabilizers(helper).beside.hull.length === 1)
  assert.ok(charge - helper.client.last().self.ship.chargeJ >= 10_000)
  assert.equal((await send(helper, units[1], 'bow-port')).status, 'rejected')
  assert.equal((await send(helper, units[1], 'aft-starboard')).status, 'accepted')
  await turning.client.see(() => stabilizers(turning).hull.length === 2)
  assert.ok(stabilizers(turning).hull.every(({ own }) => !own))
  assert.deepEqual([await gearIn(world, helper), (await record(world, turning)).state.stabilizers.map(({ mount, originId }) => [mount, originId])],
    [[], [['bow-port', helper.shipId], ['aft-starboard', helper.shipId]]])
  // They work with energy of the ship that sent them, and stop at once without consent.
  assert.equal((await cockpit(helper, 'stabilizers-stop')).status, 'accepted')
  await elapse(4)
  await helper.client.see(() => spin() < .9)
  assert.equal(stabilizers(helper).beside.program, 'stop')
  assert.equal((await cockpit(turning, 'refuse-stabilizers')).status, 'accepted')
  await helper.client.see(() => !stabilizers(helper).beside.program)
  const kept = spin()
  await restart(20)
  assert.ok(Math.abs(spin() - kept) < 1e-6 && kept > .1)
  assert.equal(stabilizers(helper).beside.hull.length, 2)
  assert.equal((await cockpit(helper, 'stabilizers-stop')).status, 'rejected')
  assert.equal((await cockpit(turning, 'allow-stabilizers')).status, 'accepted')
  assert.equal((await cockpit(helper, 'stabilizers-stop')).status, 'accepted')
  await restart(5)
  await elapse(60)
  await helper.client.see(() => entity(helper.client, turning.shipId).flight.spin === undefined)
  const worn = stabilizers(helper).beside.hull
  assert.ok(worn.every(unit => points(unit) < 1000 && points(unit) > 980))

  // Units go back to whoever sent them, worn, or to the owner of the hull.
  // A hull with units on it goes nowhere.
  assert.equal((await turning.client.ask({ kind: 'forecast-flight', program: 'landing' })).status, 'rejected')
  assert.equal((await take(helper, units[0])).status, 'accepted')
  assert.equal((await take(helper, units[0])).status, 'rejected')
  // The hull belongs to the record of the other ship, so its pilot has to see the change first.
  await turning.client.see(() => stabilizers(turning).hull.length === 1)
  assert.equal((await take(turning, units[1])).status, 'accepted')
  assert.deepEqual([await gearIn(world, helper), await gearIn(world, turning), (await record(world, turning)).state.stabilizers], [[units[0]], [units[1]], undefined])
  const kept0 = (await record(world, helper)).state.stores[storeOf(helper)].equipment.instances[0]
  assert.equal(kept0.remaining, worn.find(({ id }) => id === units[0]).remaining)
  await restart(5)
  assert.deepEqual([stabilizers(turning).hull, stabilizers(helper).beside.hull], [[], []])
  assert.equal((await turning.client.ask({ kind: 'forecast-flight', program: 'landing' })).status, 'accepted')
  assert.equal(ready(), true)
})
