const assert = require('node:assert/strict')
const { test } = require('node:test')
const { cancel, contactOf, crew, entity, flying, gap, plan, start, status } = require('./crew-fixture.cjs')

test('two pilots want to meet a third in orbit: one waits beside it, through restarts, and leaves again', { timeout: 120_000 }, async t => {
  const { people, restart, elapse, ready } = await crew(t, ['First', 'Second', 'Target']), [first, second, target] = people
  await elapse(6)
  // Nobody can meet a ship that stands on the ground, and nobody starts from there.
  const contacts = ({ entities }) => entities.filter(({ kind }) => kind === 'scanner-contact')
  await first.client.see(view => contacts(view).length)
  const [parked] = contacts(first.client.last())
  assert.equal((await plan(first, 'meeting', parked.id)).status, 'rejected')
  const taken = await start(target, 'takeoff')
  assert.equal(taken.status, 'accepted')
  await elapse(120)
  for (const person of [first, second]) assert.equal((await start(person, 'takeoff')).status, 'accepted')
  await restart(taken.result.seconds)
  await elapse(10)
  assert.deepEqual(people.map(status), ['orbit', 'orbit', 'orbit'])

  for (const { client } of people) await client.see(() => flying(client).length === 2)
  const wanted = contactOf(first, target)
  assert.notEqual(wanted, contactOf(second, target))
  // Only the scanner's own names work, and a refusal costs nothing.
  for (const other of [target.shipId, contactOf(second, target)]) {
    assert.deepEqual((await plan(first, 'meeting', other)).result, { kind: 'meeting-refused', reason: 'unavailable', targetId: other })
  }
  assert.equal((await start(first, 'meeting')).status, 'rejected')
  assert.equal((await start(first, 'landing', wanted)).status, 'rejected')
  const { result: quote } = await plan(first, 'meeting', wanted)
  assert.deepEqual([quote.kind, quote.targetId, quote.touchdownMps], ['flight-forecast', wanted, undefined])
  assert.ok(quote.reserveJ > quote.energyJ * 1.25 && quote.reserveJ < quote.freeJ)

  // Both start at the same moment, and only one gets the place.
  const rival = contactOf(second, target), charges = [first, second].map(({ client }) => client.last().self.ship.chargeJ)
  const asked = await Promise.all([start(first, 'meeting', wanted), start(second, 'meeting', rival)])
  assert.deepEqual(asked.map(({ status }) => status).sort(), ['accepted', 'rejected'])
  const won = asked.findIndex(({ status }) => status === 'accepted'), [pilot, late] = won ? [second, first] : [first, second]
  const { seconds, energyJ } = asked[won].result
  assert.equal((await plan(late, 'meeting', won ? wanted : rival)).result.reason, 'occupied')
  await pilot.client.see(() => status(pilot) === 'meeting')

  await restart(seconds / 2)
  assert.equal(status(pilot), 'meeting')
  await restart(seconds / 2)
  await elapse(20)
  assert.equal(status(pilot), 'holding')
  assert.ok(Math.abs(gap(pilot, pilot, target) - 50) < 1, `${gap(pilot, pilot, target)}`)
  // Each sees the other ship itself now, not only a contact.
  assert.ok(entity(target.client, pilot.shipId))
  const used = charges[won] - pilot.client.last().self.ship.chargeJ
  assert.ok(Math.abs(used / energyJ - 1) < .05, `${used / energyJ}`)

  // The ship it met leaves. The other one stays in its round orbit and is free again.
  assert.equal((await start(target, 'landing')).status, 'accepted')
  await pilot.client.see(() => status(pilot) === 'orbit')
  await pilot.client.see(({ self }) => self.ship.chargeJ > 0)
  assert.equal((await cancel(pilot)).status, 'rejected')
  assert.equal(ready(), true)
})
