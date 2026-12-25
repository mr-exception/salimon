const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, newCharacter, prepare } = require('./cargo-fixture.cjs')
const { editEntries, online, rewriteCheckpoint } = require('./fixture.cjs')

const entity = (client, id) => client.last().entities.find(entry => entry.id === id)
const status = ({ client, shipId }) => entity(client, shipId)?.flight?.status
const flying = client => client.last().entities.filter(({ contact }) => contact?.as === 'ship' && contact.velocity)

test('two pilots want to meet a third in orbit: one waits beside it, through restarts, and leaves again', { timeout: 120_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const people = await Promise.all(['First', 'Second', 'Target'].map(async name => newCharacter(core, await world.account(name))))
  const [first, second, target] = people
  for (const person of people) await prepare(world, person, { kind: 'ship-local', supportId: person.shipId, position: [.9, 0, -3.6] })
  const board = async person => {
    person.client = await core.connect(await person.account.login())
    await person.client.ask({ kind: 'enter' })
    await person.client.see(({ self }) => self?.ship)
    assert.equal((await act(person.client, 'sit', person.shipId + ':cockpit')).status, 'accepted')
  }
  const restart = async (seconds, edit) => {
    assert.equal(await core.close(), undefined)
    if (edit) await rewriteCheckpoint(world, { edit })
    world.skip(Math.ceil(seconds))
    core = await world.start()
    for (const person of people) await board(person)
  }
  const revision = ({ client }) => client.last().self.ship.revision
  const start = (person, program, targetId) => person.client.ask({ kind: 'start-flight', program, ...(targetId && { targetId }), shipRevision: revision(person) })
  const plan = (person, targetId) => person.client.ask({ kind: 'forecast-flight', program: 'meeting', targetId })
  /** What one ship's scanner calls the target. All three circle within 1,000 km, and only distance tells them apart. */
  const contactOf = (person, other) => {
    const position = entity(other.client, other.shipId).position.offsets.map(Number)
    return flying(person.client).map(({ id, position: { offsets } }) => ({ id, away: Math.hypot(...offsets.map((value, axis) => value - position[axis])) }))
      .sort((a, b) => a.away - b.away)[0].id
  }
  const gap = () => Math.hypot(...entity(first.client, first.shipId).position.offsets.map((value, axis) => value - entity(first.client, target.shipId).position.offsets[axis]))

  await restart(0, editEntries('ships', ships => { for (const ship of ships) ship.door = 'closed' }))
  await world.elapse(core, 6)
  // Nobody can meet a ship that stands on the ground, and nobody starts from there.
  const contacts = ({ entities }) => entities.filter(({ kind }) => kind === 'scanner-contact')
  await first.client.see(view => contacts(view).length)
  const [parked] = contacts(first.client.last())
  assert.equal((await plan(first, parked.id)).status, 'rejected')
  const taken = await start(target, 'takeoff')
  assert.equal(taken.status, 'accepted')
  await world.elapse(core, 120)
  for (const person of [first, second]) assert.equal((await start(person, 'takeoff')).status, 'accepted')
  await restart(taken.result.seconds)
  await world.elapse(core, 10)
  assert.deepEqual(people.map(status), ['orbit', 'orbit', 'orbit'])

  for (const { client } of people) await client.see(() => flying(client).length === 2)
  const wanted = contactOf(first, target)
  assert.notEqual(wanted, contactOf(second, target))
  // Only the scanner's own names work, and a refusal costs nothing.
  for (const other of [target.shipId, contactOf(second, target)]) {
    assert.deepEqual((await plan(first, other)).result, { kind: 'meeting-refused', reason: 'unavailable', targetId: other })
  }
  assert.equal((await start(first, 'meeting')).status, 'rejected')
  assert.equal((await start(first, 'landing', wanted)).status, 'rejected')
  const { result: quote } = await plan(first, wanted)
  assert.deepEqual([quote.kind, quote.targetId, quote.touchdownMps], ['flight-forecast', wanted, undefined])
  assert.ok(quote.reserveJ > quote.energyJ * 1.25 && quote.reserveJ < quote.freeJ)

  // Both start at the same moment, and only one gets the place.
  const rival = contactOf(second, target), before = first.client.last().self.ship.chargeJ
  const [go, late] = await Promise.all([start(first, 'meeting', wanted), start(second, 'meeting', rival)])
  assert.deepEqual([go.status, late.status], ['accepted', 'rejected'])
  assert.equal((await plan(second, rival)).result.reason, 'occupied')
  await first.client.see(() => status(first) === 'meeting')

  await restart(quote.seconds / 2)
  assert.equal(status(first), 'meeting')
  await restart(quote.seconds / 2)
  await world.elapse(core, 20)
  assert.equal(status(first), 'holding')
  assert.ok(Math.abs(gap() - 50) < 1, `${gap()}`)
  // Each sees the other ship itself now, not only a contact.
  assert.ok(entity(target.client, first.shipId))
  const used = before - first.client.last().self.ship.chargeJ
  assert.ok(Math.abs(used / quote.energyJ - 1) < .05, `${used / quote.energyJ}`)

  // The ship it met leaves. The other one stays in its round orbit and is free again.
  assert.equal((await start(target, 'landing')).status, 'accepted')
  await first.client.see(() => status(first) === 'orbit')
  await first.client.see(({ self }) => self.ship.chargeJ > 0)
  assert.equal((await first.client.ask({ kind: 'cancel-flight', shipRevision: revision(first) })).status, 'rejected')
  assert.equal(core.simulation.ready(), true)
})
