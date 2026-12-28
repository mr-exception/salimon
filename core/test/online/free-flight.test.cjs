const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { decodeGameplayCommand, gameplayVersion } = require('../../dist/gameplay-network/protocol.js')
const { act } = require('./cargo-fixture.cjs')
const { cancel, crew, entity, frameOf, revision, start, status, walkTo } = require('./crew-fixture.cjs')

const face = { kind: 'orient', frame: { kind: 'orbit' }, direction: [1, 0, 0] }, burn = { kind: 'burn', mode: 'ahead', percent: 10, ticks: 20 * 60 }
const autopilot = ({ client }) => client.last().self?.ship?.autopilot ?? { revision: '0', queue: [], outcomes: [] }
const now = ({ client }) => Number(client.last().tick)
/** Send a request for free flight, against the ship or the queue that the pilot sees, and wait until its outcome shows. */
async function send(person, intent, operationId = randomUUID()) {
  const seen = intent.kind === 'start-free' ? { shipRevision: revision(person) } : intent.kind === 'forecast-free' ? {} : { queueRevision: autopilot(person).revision }
  const answer = await person.client.ask({ ...seen, ...intent }, operationId), { shipRevision, queueRevision } = answer.result ?? {}
  if (shipRevision) await person.client.see(({ self }) => self.ship.revision === shipRevision)
  if (queueRevision) await person.client.see(() => BigInt(autopilot(person).revision) >= BigInt(queueRevision))
  return answer
}
const forecast = async (person, program, when) => (await send(person, { kind: 'forecast-free', program, ...(when && { when }) })).result
const ended = person => autopilot(person).outcomes.map(({ program, why }) => [program.kind, why])
async function takeOff(pilot, restart) {
  const { result: { seconds } } = await start(pilot, 'takeoff')
  await restart(seconds + 5)
  assert.equal(status(pilot), 'orbit')
}

test('the protocol takes only complete and finite requests for free flight', () => {
  const command = (intent, version = gameplayVersion) => decodeGameplayCommand(JSON.stringify({ version, kind: 'command', sequence: '1', operationId: 'one', intent }))
  const target = { kind: 'target', targetId: 'contact:1' }
  for (const program of [face, burn, { kind: 'coast', ticks: 60 }, { kind: 'velocity', frame: target, velocityMps: [0, 0, 0] }, { kind: 'capture' }]) {
    for (const intent of [{ kind: 'forecast-free', program }, { kind: 'forecast-free', program, when: 'next' }, { kind: 'start-free', program, shipRevision: '1' }, { kind: 'queue-free', program, start: '99', queueRevision: '0' }]) {
      assert.deepEqual(command(intent).intent, intent)
      assert.throws(() => command(intent, gameplayVersion - 1))
    }
  }
  for (const intent of [{ kind: 'drop-queued', queueRevision: '1' }, { kind: 'drop-queued', programId: 'one', queueRevision: '1' }, { kind: 'resume-queue', queueRevision: '1' }]) assert.deepEqual(command(intent).intent, intent)
  for (const program of [undefined, null, { ...face, direction: [1, 0] }, { ...face, direction: [null, 0, 0] }, { ...face, frame: { kind: 'star' } }, { ...face, frame: { kind: 'target' } }, { ...face, plane: [0, 0, 1] },
    { ...burn, mode: 'left' }, { ...burn, percent: 1.5 }, { ...burn, ticks: -1 }, { ...burn, ticksLeft: 9 }, { kind: 'coast' }, { kind: 'capture', stage: 'round' }, { kind: 'takeoff' }]) {
    assert.throws(() => command({ kind: 'forecast-free', program }), JSON.stringify(program))
  }
  for (const intent of [{ kind: 'start-free', program: face }, { kind: 'start-free', program: face, shipRevision: '1', when: 'next' }, { kind: 'queue-free', program: face, queueRevision: '0' },
    { kind: 'queue-free', program: face, start: 'soon', queueRevision: '0' }, { kind: 'resume-queue' }]) assert.throws(() => command(intent), JSON.stringify(intent))
})

test('only the seated owner of a closed ship in orbit starts a free program, once, and it flies on through a restart', { timeout: 120_000 }, async t => {
  const { people, restart, elapse, ready } = await crew(t, ['Pilot', 'Other']), [pilot, other] = people
  const rejected = async (intent, id) => assert.equal((await send(pilot, intent, id)).status, 'rejected', JSON.stringify(intent))

  assert.deepEqual(await forecast(pilot, face), { kind: 'free-refused', reason: 'busy' })
  await rejected({ kind: 'queue-free', program: face, start: 'next' })
  await takeOff(pilot, restart)
  assert.equal(autopilot(pilot).revision, '0')

  const charge = () => pilot.client.last().self.ship.chargeJ, before = charge(), old = revision(pilot)
  for (const program of [{ ...burn, percent: 0 }, { ...burn, percent: 101 }, { ...burn, ticks: 3601 * 60 }, { ...face, direction: [2, 0, 0] }, { kind: 'velocity', frame: { kind: 'orbit' }, velocityMps: [1e9, 0, 0] }, { kind: 'coast', ticks: 0 }]) {
    await rejected({ kind: 'forecast-free', program })
    await rejected({ kind: 'queue-free', program, start: 'next' })
  }
  await rejected({ kind: 'start-free', program: face, shipRevision: '0' })
  const chair = pilot.shipId + ':cockpit'
  assert.equal((await act(pilot.client, 'stand', chair)).status, 'accepted')
  await rejected({ kind: 'start-free', program: face })
  await rejected({ kind: 'queue-free', program: face, start: 'next' })
  assert.equal((await act(pilot.client, 'sit', chair)).status, 'accepted')
  assert.deepEqual([status(pilot), revision(pilot)], ['orbit', old])

  // Only what the own scanner shows can be a target, by the name that it has there.
  const towards = targetId => ({ ...face, frame: { kind: 'target', targetId } })
  const contact = as => pilot.client.last().entities.find(entry => entry.contact?.as === as)
  await pilot.client.see(() => contact('station') && contact('ship'))
  for (const id of [other.shipId, pilot.shipId, 'station', contact('ship').id]) assert.deepEqual(await forecast(pilot, towards(id)), { kind: 'free-refused', reason: 'no-target' })
  await rejected({ kind: 'start-free', program: towards(other.shipId) })
  await rejected({ kind: 'queue-free', program: towards(other.shipId), start: 'next' })
  const seen = await forecast(pilot, towards(contact('station').id))
  assert.deepEqual([seen.kind, seen.program], ['free-forecast', 'orient'])
  assert.ok(seen.path.length > 1 && seen.path.length <= 65 && seen.lap.length > 20 && seen.lap.length <= 65)
  assert.ok(!JSON.stringify(seen).includes(other.shipId))

  const quote = await forecast(pilot, burn)
  assert.deepEqual([quote.kind, quote.ended, quote.seconds], ['free-forecast', 'done', 20])
  assert.ok(Math.abs(quote.energyJ - 4e7) < 1e4 && quote.reserveJ >= quote.energyJ * 1.25 && quote.returnJ > 0)
  // A repeated request starts nothing twice.
  const request = { kind: 'start-free', program: burn, shipRevision: revision(pilot) }, id = randomUUID()
  const [first, again] = [await send(pilot, request, id), await send(pilot, request, id)]
  assert.equal(first.result.kind, 'free-started')
  assert.deepEqual(again.result, first.result)
  assert.equal(status(pilot), 'burn')
  assert.deepEqual([autopilot(pilot).active.id, autopilot(pilot).active.program.kind], [first.result.id, 'burn'])
  await rejected({ kind: 'start-free', program: face })
  assert.equal((await start(pilot, 'landing')).status, 'rejected')
  const speed = () => Math.hypot(...entity(pilot.client, pilot.shipId).flight.velocity), slow = speed()

  await restart(5)
  const tick = now(pilot)
  await elapse(20)
  await pilot.client.see(() => now(pilot) >= tick + 1200)
  assert.ok(speed() - slow > 20)
  const used = before - charge()
  assert.ok(Math.abs(used - quote.energyJ) < quote.energyJ * .02 + 1e6, `${used} ${quote.energyJ}`)
  assert.equal(status(pilot), 'drifting')
  const { outcomes: [outcome], active } = autopilot(pilot)
  assert.deepEqual([outcome.id, outcome.program, outcome.why, active], [first.result.id, burn, 'done', undefined])
  assert.ok(Math.abs(outcome.usedJ - quote.energyJ) < 1e4 && Math.abs(outcome.endTick - outcome.startTick - 1200) <= 1)
  assert.ok(Math.abs(pilot.client.last().epochS * 60 % 1 - .5) > .49)

  // The next one starts from the orbit that the last one left, and can be called off.
  assert.equal((await send(pilot, { kind: 'start-free', program: { kind: 'coast', ticks: 3600 * 60 } })).result?.kind, 'free-started')
  assert.equal((await cancel(pilot)).result?.kind, 'flight-cancelled')
  assert.deepEqual(ended(pilot), [['burn', 'done'], ['coast', 'cancelled']])
  assert.equal((await cancel(pilot)).status, 'rejected')

  // From here it returns to the default orbit, also through a restart, and lands.
  assert.equal((await start(pilot, 'landing')).status, 'rejected')
  const home = await send(pilot, { kind: 'start-free', program: { kind: 'capture' } })
  assert.equal(home.result?.kind, 'free-started')
  await restart(home.result.seconds / 2)
  assert.equal(status(pilot), 'capture')
  await restart(home.result.seconds / 2 + 10)
  assert.equal(status(pilot), 'orbit')
  const landing = await start(pilot, 'landing')
  assert.equal(landing.status, 'accepted')
  await restart(landing.result.seconds + 5)
  assert.equal(status(pilot), undefined)
  assert.equal(ready(), true)
})

test('queued programs start by themselves while their owner is away, one after the other, and wait after an interruption', { timeout: 120_000 }, async t => {
  const { people, restart, elapse } = await crew(t, ['Pilot', 'Other']), [pilot, other] = people
  await takeOff(pilot, restart)
  const queue = (program, start = 'next', more) => send(pilot, { kind: 'queue-free', program, start, ...more })
  const rejected = async answer => assert.equal((await answer).status, 'rejected')
  const later = String(now(pilot) + 60 * 60), week = 7 * 86_400 * 60

  await rejected(queue(face, String(now(pilot) - 1)))
  await rejected(queue(face, String(now(pilot) + week + 3600)))
  await rejected(queue(face, later, { queueRevision: '7' }))
  const id = randomUUID(), request = { kind: 'queue-free', program: face, start: later, queueRevision: '0' }
  const [first, again] = [await send(pilot, request, id), await send(pilot, request, id)]
  assert.deepEqual([first.result.queueRevision, again.result], ['1', first.result])
  await rejected(queue(burn, String(later - 60)))
  // A forecast of the next one starts after the first.
  const ahead = await forecast(pilot, burn, 'next')
  assert.ok(Number(ahead.startTick) > Number(later) && ahead.seconds === 20)
  assert.equal((await queue(burn)).status, 'accepted')
  assert.equal((await queue({ kind: 'coast', ticks: 600 })).status, 'accepted')
  for (let count = 3; count < 8; count++) assert.equal((await queue({ kind: 'coast', ticks: 600 })).status, 'accepted')
  await rejected(queue(face))
  const extra = autopilot(pilot).queue.slice(3)
  for (const { id: programId } of extra) assert.equal((await send(pilot, { kind: 'drop-queued', programId })).status, 'accepted')
  await rejected(send(pilot, { kind: 'drop-queued', programId: extra[0].id }))
  assert.deepEqual(autopilot(pilot).queue.map(({ id, program, startTick }) => [id === first.result.id, program.kind, startTick]), [[true, 'orient', later], [false, 'burn', undefined], [false, 'coast', undefined]])
  // Nothing else flies the ship meanwhile, and nobody else sees or changes its queue.
  assert.equal((await start(pilot, 'landing')).status, 'rejected')
  assert.equal(other.client.last().self.ship.autopilot, undefined)

  // The owner goes. Only the other one stays connected.
  pilot.client.ws.terminate()
  await elapse(100)
  await restart(0, { entering: [pilot], seated: () => false })
  // It wakes up in its pod.
  await walkTo(pilot, frameOf(pilot), [.9, -3.6])
  assert.equal((await act(pilot.client, 'sit', pilot.shipId + ':cockpit')).status, 'accepted')
  await elapse(30)
  await pilot.client.see(() => autopilot(pilot).outcomes.length === 3)
  assert.deepEqual(ended(pilot), [['orient', 'done'], ['burn', 'done'], ['coast', 'done']])
  const [turned, burned, coasted] = autopilot(pilot).outcomes
  assert.deepEqual([turned.id, burned.id, coasted.id].length, new Set([turned.id, burned.id, coasted.id]).size)
  assert.ok(Number(turned.startTick) >= Number(later) && Number(turned.startTick) <= Number(later) + 5)
  assert.ok(Number(burned.startTick) >= Number(turned.endTick) && Number(coasted.startTick) >= Number(burned.endTick))
  assert.ok(Math.abs(burned.usedJ - 4e7) < 1e4)

  // Calling one off holds the rest until the owner lets it go on.
  assert.equal((await queue({ kind: 'coast', ticks: 3600 * 60 })).status, 'accepted')
  await pilot.client.see(() => status(pilot) === 'coast')
  assert.equal((await queue(face)).status, 'accepted')
  assert.equal((await cancel(pilot)).status, 'accepted')
  assert.deepEqual(autopilot(pilot).held, { reason: 'cancelled' })
  await elapse(10)
  assert.deepEqual([status(pilot), autopilot(pilot).queue.length], ['drifting', 1])
  assert.equal((await send(pilot, { kind: 'resume-queue' })).status, 'accepted')
  await elapse(30)
  await pilot.client.see(() => ended(pilot).at(-1).join() === 'orient,done')

  // What cannot start stays in the queue and holds it, also through a restart.
  assert.equal((await queue({ kind: 'velocity', frame: { kind: 'planet' }, velocityMps: [0, 0, 0] })).status, 'accepted')
  await pilot.client.see(() => autopilot(pilot).held)
  await restart(5, { entering: [pilot] })
  assert.deepEqual([autopilot(pilot).held, autopilot(pilot).queue.length, status(pilot)], [{ reason: 'unreachable' }, 1, 'drifting'])
  assert.equal((await send(pilot, { kind: 'drop-queued' })).status, 'accepted')
  assert.deepEqual([autopilot(pilot).held, autopilot(pilot).queue], [undefined, []])
})
