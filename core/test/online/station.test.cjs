const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { act } = require('./cargo-fixture.cjs')
const { cancel, crew, entity, frameOf, plan, start, status, walkTo } = require('./crew-fixture.cjs')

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

test('people walk from one docked Scout through the station into another, and whoever stays behind stays on its deck', { timeout: 180_000 }, async t => {
  const { people, restart, elapse, ready } = await crew(t, ['First', 'Second']), [first, second] = people
  const { station } = await openStarterCatalog(), hall = 'station:' + station.id
  const door = ({ client }, ship, action) => act(client, action, ship.shipId + ':entry')
  const inside = ({ shipId }) => 'ship:' + shipId
  await elapse(6)
  const up = await start(first, 'takeoff')
  await elapse(60)
  await start(second, 'takeoff')
  await restart(up.result.seconds)
  await elapse(10)
  for (const person of people) await person.client.see(() => stationOf(person))
  const trips = await Promise.all(people.map(person => start(person, 'meeting', stationOf(person).id)))
  await restart(Math.max(...trips.map(({ result }) => result.seconds)) + 20)
  const dockings = await Promise.all(people.map(person => start(person, 'docking')))
  await restart(Math.max(...dockings.map(({ result }) => result.seconds)) + 20)
  assert.deepEqual(people.map(status), ['docked', 'docked'])

  // One's own door opens from inside. The other one is out of reach until one stands in front of it.
  assert.equal((await act(first.client, 'stand', first.shipId + ':cockpit')).status, 'accepted')
  await walkTo(first, inside(first), [0, 4.8])
  assert.equal((await door(first, second, 'open')).status, 'rejected')
  assert.equal((await door(first, first, 'open')).status, 'accepted')
  await walkTo(first, hall, [0, 0])
  await restart(60, { seated: person => person === second })
  assert.deepEqual([frameOf(first), status(first)], [hall, 'docked'])
  assert.equal(first.client.last().self.ship, undefined)
  // The door of the first Scout is open, so it cannot leave, and the second one still flies its own way.
  const [x, y] = station.ports.find(({ id }) => id === port(second)).side
  await walkTo(first, hall, [x * 5.5, y * 5.5])
  assert.equal((await door(first, second, 'open')).status, 'accepted')
  await walkTo(first, inside(second), [0, 1])
  assert.equal((await act(first.client, 'sit', second.shipId + ':cockpit')).status, 'rejected')
  assert.equal((await start(second, 'undocking')).status, 'rejected')

  // It leaves with its door closed, and the station stays with everyone on it.
  await walkTo(first, hall, [x * 5.5, y * 5.5])
  assert.equal((await door(first, second, 'close')).status, 'accepted')
  const leaving = await start(second, 'undocking')
  assert.equal(leaving.status, 'accepted')
  await restart(leaving.result.seconds + 20, { seated: person => person === second })
  assert.deepEqual([status(second), frameOf(first), status(first)], ['holding', hall, 'docked'])
  // Its opening is shut now.
  await first.client.ask({ kind: 'walk-to', frameId: inside(second), x: 0, y: 1 })
  await first.client.see(({ self }) => self.route === 'failed')
  await walkTo(first, hall, [0, 0])
  await walkTo(first, inside(first), [0, 4.8])
  assert.equal((await door(first, first, 'close')).status, 'accepted')

  // What someone drops on the deck lies there for everyone, also after a restart.
  const { gear: [suit], revision: carriedRevision } = first.client.last().self.cargo
  const undressed = await first.client.ask({ kind: 'place-gear', gearId: suit.id, to: { kind: 'inventory' }, carriedRevision })
  assert.equal(undressed.status, 'accepted')
  assert.equal((await door(first, first, 'open')).status, 'accepted')
  await walkTo(first, hall, [1, 0])
  const put = await first.client.ask({ kind: 'drop-gear', gearId: suit.id, carriedRevision: undressed.result.carriedRevision })
  assert.equal(put.status, 'accepted')
  await second.client.see(() => entity(second.client, put.result.lootId)?.position.frameId === hall)
  await first.client.see(({ self }) => self.loot?.some(({ id, gear }) => id === put.result.lootId && gear[0].id === suit.id))
  await walkTo(first, hall, [0, 0])
  // Picked up again, it is part of what falls when its owner leaves.
  const pile = first.client.last().self.loot[0]
  assert.equal((await first.client.ask({ kind: 'take-loot-gear', lootId: pile.id, lootRevision: pile.revision, gearId: suit.id,
    carriedRevision: first.client.last().self.cargo.revision })).status, 'accepted')
  const { result: { lootId } } = await first.client.ask({ kind: 'leave' })
  const dropped = () => entity(second.client, 'loot:' + lootId)
  await second.client.see(dropped)
  await restart(5, { seated: person => person === second, entering: [second] })
  await second.client.see(dropped)
  assert.deepEqual([dropped().position.frameId, dropped().position.offsets.map(Number)], [hall, [0, 0, 0]])
  assert.equal(ready(), true)
})
