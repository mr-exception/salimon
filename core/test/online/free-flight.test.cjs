const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { act } = require('./cargo-fixture.cjs')
const { decodeGameplayCommand, gameplayVersion } = require('../../dist/gameplay-network/protocol.js')
const { cancel, crew, entity, revision, start, status } = require('./crew-fixture.cjs')

// Clients cannot ask for free flight before #1377, so the test puts its intents in place of a forecast on their way to the region.
test('no client can ask for free flight', () => {
  const command = intent => JSON.stringify({ version: gameplayVersion, kind: 'command', sequence: '1', operationId: randomUUID(), intent })
  assert.doesNotThrow(() => decodeGameplayCommand(command({ kind: 'cancel-flight', shipRevision: '1' })))
  const program = { kind: 'coast', ticksLeft: 60 }
  for (const intent of [{ kind: 'forecast-free', program }, { kind: 'start-free', program, shipRevision: '1' }, { kind: 'start-flight', program: 'coast', shipRevision: '1' }]) {
    assert.throws(() => decodeGameplayCommand(command(intent)))
  }
})

test('only the seated owner of a closed ship in orbit starts a free program, once, and it flies on through a restart', { timeout: 120_000 }, async t => {
  let replacement
  const intercept = command => {
    if (command.kind !== 'intent' || !replacement) return command
    const intent = replacement
    replacement = undefined
    return { ...command, intent }
  }
  const { people, restart, elapse, ready } = await crew(t, ['Pilot', 'Other'], { intercept }), [pilot, other] = people
  const send = (person, intent, operationId = randomUUID()) => {
    replacement = intent
    return person.client.ask({ kind: 'forecast-flight', program: 'landing' }, operationId)
  }
  const face = { kind: 'orient', frame: { kind: 'orbit' }, direction: [1, 0, 0] }, burn = { kind: 'burn', mode: 'ahead', percent: 10, ticksLeft: 20 * 60 }
  const begin = (person, program, shipRevision = revision(person)) => ({ kind: 'start-free', program, shipRevision })

  assert.deepEqual((await send(pilot, { kind: 'forecast-free', program: face })).result, { kind: 'free-refused', reason: 'busy' })
  const { result: { seconds } } = await start(pilot, 'takeoff')
  await restart(seconds + 5)
  assert.equal(status(pilot), 'orbit')

  const charge = () => pilot.client.last().self.ship.chargeJ, before = charge(), old = revision(pilot)
  for (const program of [{ ...burn, percent: 0 }, { ...burn, percent: 101 }, { ...burn, ticksLeft: 3601 * 60 }, { ...burn, mode: 'left' }, { kind: 'coast', ticksLeft: 1.5 },
    { ...face, direction: [2, 0, 0] }, { ...face, direction: [Infinity, 0, 0] }, { ...face, frame: { kind: 'target', targetId: other.shipId } }, { kind: 'capture', stage: 'transfer' }]) {
    assert.equal((await send(pilot, { kind: 'forecast-free', program })).status, 'rejected', JSON.stringify(program))
  }
  assert.equal((await send(pilot, begin(pilot, face, '0'))).status, 'rejected')
  const chair = pilot.shipId + ':cockpit'
  assert.equal((await act(pilot.client, 'stand', chair)).status, 'accepted')
  assert.equal((await send(pilot, begin(pilot, face))).status, 'rejected')
  assert.equal((await act(pilot.client, 'sit', chair)).status, 'accepted')
  assert.deepEqual([status(pilot), revision(pilot)], ['orbit', old])

  const { result: quote } = await send(pilot, { kind: 'forecast-free', program: burn })
  assert.deepEqual([quote.kind, quote.ended, quote.seconds], ['free-forecast', 'done', 20])
  assert.ok(Math.abs(quote.energyJ - 4e7) < 1e4 && quote.reserveJ >= quote.energyJ * 1.25 && quote.returnJ > 0)
  // A repeated request starts nothing twice.
  const request = begin(pilot, burn), id = randomUUID()
  const [first, again] = [await send(pilot, request, id), await send(pilot, request, id)]
  assert.equal(first.result.kind, 'free-started')
  assert.deepEqual(again.result, first.result)
  await pilot.client.see(({ self }) => self.ship.revision === first.result.shipRevision)
  assert.equal((await send(pilot, begin(pilot, face))).status, 'rejected')
  assert.equal((await start(pilot, 'landing')).status, 'rejected')
  const speed = () => Math.hypot(...entity(pilot.client, pilot.shipId).flight.velocity), slow = speed()

  await restart(5)
  const { tick } = pilot.client.last()
  await elapse(20)
  await pilot.client.see(seen => BigInt(seen.tick) >= BigInt(tick) + 1200n)
  assert.ok(speed() - slow > 20)
  const used = before - charge()
  assert.ok(Math.abs(used - quote.energyJ) < quote.energyJ * .02 + 1e6, `${used} ${quote.energyJ}`)
  assert.equal(status(pilot), 'drifting')
  // The next one starts from the orbit that the last one left, and can be called off.
  const drift = await send(pilot, begin(pilot, { kind: 'coast', ticksLeft: 3600 * 60 }))
  assert.equal(drift.result?.kind, 'free-started')
  await pilot.client.see(({ self }) => self.ship.revision === drift.result.shipRevision)
  const stopped = await cancel(pilot)
  assert.equal(stopped.result?.kind, 'flight-cancelled')
  assert.equal((await cancel(pilot)).status, 'rejected')
  assert.equal(ready(), true)
})
