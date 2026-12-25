const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { act } = require('./cargo-fixture.cjs')
const { cancel, crew, entity, plan, start, status } = require('./crew-fixture.cjs')

const stationOf = ({ client }) => client.last().entities.find(({ contact }) => contact?.as === 'station')
/** The station, once this person's scanner has found it. */
const findStation = person => person.client.see(() => stationOf(person)).then(() => stationOf(person))
const flight = ({ client, shipId }) => entity(client, shipId).flight
const port = person => flight(person).port

test('a Scout finds the station, docks with its turning port and leaves again through restarts, while others keep their own ports', { timeout: 180_000 }, async t => {
  const { people, restart, elapse, ready } = await crew(t, ['First', 'Second']), [first, second] = people
  const { station } = await openStarterCatalog()
  await elapse(6)
  // Everybody finds it from the ground on, but only a ship in orbit can fly there.
  await Promise.all(people.map(findStation))
  assert.ok(stationOf(first).contact.velocity.some(Boolean))
  assert.notEqual(stationOf(first).id, stationOf(second).id)
  assert.equal((await start(first, 'meeting', stationOf(first).id)).status, 'rejected')
  const up = await start(first, 'takeoff')
  await elapse(60)
  await start(second, 'takeoff')
  await restart(up.result.seconds)
  await elapse(10)
  await Promise.all(people.map(findStation))

  const trips = await Promise.all(people.map(person => start(person, 'meeting', stationOf(person).id)))
  assert.deepEqual(trips.map(({ status }) => status), ['accepted', 'accepted'])
  await first.client.see(() => port(first))
  await second.client.see(() => port(second))
  const own = port(first)
  assert.ok(station.ports.some(({ id }) => id === own) && port(second) !== own)
  // Calling the flight off gives the port back.
  assert.equal((await cancel(second)).status, 'accepted')
  await second.client.see(() => status(second) !== 'meeting')
  assert.equal(port(second), undefined)
  await restart(trips[0].result.seconds)
  await elapse(20)
  assert.equal(status(first), 'holding')

  // Nobody has to allow it.
  const docking = await start(first, 'docking')
  assert.equal(docking.status, 'accepted')
  await restart(docking.result.seconds / 2)
  assert.equal(status(first), 'docking')
  await elapse(docking.result.seconds / 2 + 20)
  await first.client.see(() => status(first) === 'docked')
  const turning = () => Math.hypot(...flight(first).spin) * 180 / Math.PI
  assert.ok(Math.abs(turning() - 1) < 1e-9)
  await restart(3600)
  assert.deepEqual([status(first), port(first)], ['docked', own])
  for (const program of ['landing', 'docking', 'steadying', 'meeting']) {
    assert.equal((await start(first, program, program === 'meeting' ? stationOf(first)?.id : undefined)).status, 'rejected')
  }

  const leaving = await start(first, 'undocking')
  assert.equal(leaving.status, 'accepted')
  await first.client.see(() => status(first) === 'undocking')
  assert.equal((await cancel(first)).status, 'rejected')
  await restart(leaving.result.seconds + 20)
  assert.deepEqual([status(first), flight(first).spin], ['holding', undefined])
  assert.equal((await cancel(first)).status, 'accepted')
  const landing = await plan(first, 'landing')
  assert.equal(landing.result.kind, 'flight-forecast')
  assert.equal(ready(), true)
})
