import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeGameplayCommand, encodeGameplayCommand, gameplayVersion, type FreeFlightProgram } from '../../core/src/gameplay-network/protocol.ts'
import { frameAt, isFreeProgram } from '../../core/src/flight/free-flight.ts'
import { SampleServer, settle } from '../tests/online-panels/sampleServer.ts'
import { add, length, normal, scale, sub, type Vec3 } from './math.ts'
import { coastedM, momentAt } from './online/cockpitWorld.ts'
import { describe, draftOf, emptyQueue, freshDraft, heights, outdated, planOf, plannedPaths, programOf, refusalText, seenFrom, startOf, type FreeDraft, type FreePlan } from './online/freeFlight.ts'
import { ShipRequests } from './online/shipRequests.ts'
import type { OnlineContact, OnlineFlight } from './online/world.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds
const { radiusM, muM3PerS2 } = home.planet, at: Vec3 = [0, radiusM + 100_000, 0], round = Math.sqrt(muM3PerS2 / length(at))
const flight: OnlineFlight = { status: 'orbit', positionM: at, velocityMps: [round, 0, 0], heading: [1, 0, 0], altitudeM: 100_000, speedMps: round }
const other: OnlineContact = { id: 'contact:0a1c', as: 'ship', positionM: [3000, at[1], 4000], velocity: [round, 7, 0], ageS: 0 }
const draft = (part: Partial<FreeDraft>) => programOf({ ...freshDraft, ...part }, [other])

test('a form becomes exactly the program that it shows, and Core can read it', () => {
  const programs: [Partial<FreeDraft>, FreeFlightProgram][] = [
    [{}, { kind: 'orient', frame: { kind: 'orbit' }, direction: [1, 0, 0] }],
    [{ frame: 'planet', direction: ['0', '−2', '0'] }, { kind: 'orient', frame: { kind: 'planet' }, direction: [0, -1, 0] }],
    [{ kind: 'burn', mode: 'reverse', percent: '100', burnS: '2,5' }, { kind: 'burn', mode: 'reverse', percent: 100, ticks: 150 }],
    [{ kind: 'burn', percent: '1', timed: false }, { kind: 'burn', mode: 'ahead', percent: 1, ticks: 216_000 }],
    [{ kind: 'coast', coastMin: '1440' }, { kind: 'coast', ticks: 5_184_000 }],
    [{ kind: 'velocity', frame: 'target', targetId: other.id, velocityMps: ['-3', '0', '.5'.padStart(3, '0')] }, { kind: 'velocity', frame: { kind: 'target', targetId: other.id }, velocityMps: [-3, 0, .5] }],
    [{ kind: 'match', frame: 'target', targetId: other.id, velocityMps: ['5', '5', '5'] }, { kind: 'velocity', frame: { kind: 'target', targetId: other.id }, velocityMps: [0, 0, 0] }],
    [{ kind: 'capture', frame: 'target' }, { kind: 'capture' }],
  ]
  for (const [part, program] of programs) {
    const made = draft(part)
    assert.deepEqual(made, program)
    const intent = { kind: 'forecast-free', program, when: 'next' } as const
    assert.deepEqual(decodeGameplayCommand(encodeGameplayCommand({ version: gameplayVersion, kind: 'command', sequence: '1', operationId: 'one', intent })).intent, intent)
    // The form for an interrupted program asks for the same thing again.
    assert.deepEqual(programOf(draftOf(program), [other]), program)
  }
  const [x, y, z] = [3, 4, 12].map(value => value / 13)
  assert.deepEqual(draft({ direction: ['3', '4', '12'] }), { kind: 'orient', frame: { kind: 'orbit' }, direction: [x, y, z] })
})

test('a form that no program can describe says what to change', () => {
  for (const [part, why] of [
    [{ kind: 'burn', percent: '0' }, /1 to 100/], [{ kind: 'burn', percent: '101' }, /1 to 100/], [{ kind: 'burn', percent: '1.5' }, /without decimals/], [{ kind: 'burn', burnS: '3601' }, /3600 seconds/],
    [{ kind: 'burn', burnS: '' }, /seconds/], [{ kind: 'coast', coastMin: '1441' }, /1440 minutes/], [{ kind: 'coast', coastMin: '0' }, /minutes/], [{ direction: ['0', '0', '0'] }, /differ from 0/], [{ direction: ['1', 'e5', '0'] }, /number/],
    [{ kind: 'velocity', velocityMps: ['9999', '999', '0'] }, /10 km/], [{ kind: 'match', frame: 'target' }, /Choose a ship/], [{ frame: 'target', targetId: 'contact:gone' }, /Choose a ship/],
  ] as const) assert.match(String(draft(part as Partial<FreeDraft>)), why)
  // Everything that the form lets through is inside the limits that Core knows.
  assert.ok(isFreeProgram({ kind: 'velocity', frame: { kind: 'orbit' }, velocityMps: [10_000, 0, 0] }) && typeof draft({ kind: 'velocity', velocityMps: ['10000', '0', '0'] }) !== 'string')
})

test('a start is a tick of Core, in the order of the queue', () => {
  const entry = { id: 'one', program: { kind: 'capture' } as const }, start = (startMin: string, queue = [entry] as readonly { id: string; program: { kind: 'capture' }; startTick?: string }[]) => startOf({ start: 'later', startMin }, 1000, { ...emptyQueue, queue })
  assert.deepEqual([startOf({ start: 'now', startMin: '' }, 1000), startOf({ start: 'next', startMin: '' }, 1000), start('1.5')], [{}, { when: 'next' }, { when: '6400' }])
  assert.match(String(start('0')), /within the next 10080 minutes/)
  assert.match(String(start('10081')), /within/)
  assert.match(String(start('1', [{ ...entry, startTick: '9000' }, entry])), /queued earlier/)
  assert.match(String(start('1', Array(8).fill(entry))), /at most 8/)
  assert.match(String(startOf({ start: 'now', startMin: '' }, 1000, { ...emptyQueue, active: { ...entry, startTick: '1', usedJ: 0 } })), /running/)
})

test('velocities and the bow are shown along the axes that Core flies by', () => {
  const orbit = seenFrom('orbit', { ...flight, velocityMps: [round + 5, 2, 0], heading: [0, 0, 1] }, undefined, home.planet)!
  for (const [axis, value] of [5, 2, 0].entries()) assert.ok(Math.abs(orbit.velocityMps[axis]! - value) < .02, String(orbit.velocityMps))
  assert.ok(Math.abs(seenFrom('orbit', { ...flight, velocityMps: [round, 0, 40] }, undefined, home.planet)!.velocityMps[0]) < 1, 'a turned orbit is still a round one')
  assert.deepEqual(orbit.bow.map(value => Math.round(value * 100) / 100 || 0), [0, 0, 1])
  assert.deepEqual(seenFrom('planet', flight, undefined, home.planet)!.velocityMps, flight.velocityMps)
  assert.equal(seenFrom('target', flight, undefined, home.planet), undefined)
  // Four seconds after the pulse the target has moved on, and the shown axes with it.
  const later = { ...other, ageS: 4 }, shown = seenFrom('target', flight, later, home.planet)!
  const there = coastedM(later, home.planet), pull = scale(there, -muM3PerS2 / length(there) ** 3 * 4), core = frameAt({ kind: 'target', targetId: other.id }, { motion: flight }, { positionM: there, velocityMps: add(other.velocity!, pull) }, home.planet)!
  const towards = normal(sub(there, at)), closing = sub(flight.velocityMps, core.velocityMps)
  assert.ok(Math.abs(shown.velocityMps[0] - towards.reduce((sum, value, axis) => sum + value * closing[axis]!, 0)) < .05)
})

const plan = (part: Partial<FreePlan> = {}): FreePlan => ({ program: { kind: 'capture' }, forecast: { startTick: '1000', seconds: 100, energyJ: 1, reserveJ: 2, returnJ: 3, freeJ: 9, thrusterWear: 1, ended: 'done',
  path: [[0, 0, radiusM + 100_000, 0], [100, 300_000, radiusM + 90_000, 0]], lap: [[130, 400_000, radiusM + 80_000, 0]] }, ...part })

test('the foreseen way is drawn where Core puts it, and joins its lap', () => {
  const { path, lap } = plan().forecast, [way, after] = plannedPaths({ path, lap })
  assert.deepEqual([way!.kind, way!.positionsM], ['plan', [[0, radiusM + 100_000, 0], [300_000, radiusM + 90_000, 0]]])
  assert.deepEqual([after!.kind, after!.positionsM], ['after', [way!.positionsM[1], [400_000, radiusM + 80_000, 0]]])
  assert.equal(heights([path[0]!], home.planet), '100 km')
  assert.match(heights([path[0]!, [9, 0, radiusM + 250_000, 0]], home.planet), /^100 km to 250 km$/)
})

test('a forecast is dropped as soon as it no longer tells what would happen', () => {
  const now = { tick: 1200, queue: emptyQueue, scout: { flight, scanner: { bodies: [], powered: true, chart: { bodies: '0', routes: '0' }, contacts: [other] } } }
  const target = plan({ program: { kind: 'velocity', frame: { kind: 'target', targetId: other.id }, velocityMps: [0, 0, 0] } })
  assert.deepEqual([outdated(plan(), '0', now), outdated(target, '0', now), outdated(plan({ when: 'next' }), '0', { ...now, scout: { flight: { ...flight, status: 'burn' } } })], [undefined, undefined, undefined])
  assert.match(outdated(plan(), '0', { ...now, tick: 4601 })!, /passed/)
  assert.match(outdated(plan({ when: '1000' }), '0', now)!, /passed/)
  assert.match(outdated(plan(), '0', { ...now, queue: { ...emptyQueue, revision: '1' } })!, /queue has changed/)
  assert.match(outdated(plan(), '0', { ...now, scout: { flight: { ...flight, status: 'burn' } } })!, /another program/)
  for (const contacts of [[], [{ ...other, as: 'unknown' as const }]]) assert.match(outdated(target, '0', { ...now, scout: { flight, scanner: { ...now.scout.scanner, contacts } } })!, /target/)
  assert.match(outdated(plan(), '0', { ...now, scout: {} })!, /landed/)
})

test('the moments of programs follow the clock of Core', () => {
  assert.equal(momentAt(3600, 90), new Date(Date.parse(momentAt(0)) + 3_690_000).toISOString())
})

test('programs and refusals are told in words, and hidden ships stay hidden', () => {
  assert.equal(describe({ kind: 'burn', mode: 'reverse', percent: 10, ticks: 1200 }, []), 'Burn reverse at 10 % for 20 s')
  assert.equal(describe({ kind: 'orient', frame: { kind: 'orbit' }, direction: [0, -1, 0] }, []), 'Turn the bow: Down, seen from a round orbit here')
  assert.equal(describe({ kind: 'velocity', frame: { kind: 'target', targetId: other.id }, velocityMps: [-3, 0, 0] }, [other]), 'Reach Away from it 3 m/s, relative to Flying Scout A1C')
  assert.equal(describe({ kind: 'velocity', frame: { kind: 'target', targetId: 'contact:secret' }, velocityMps: [0, 0, 0] }, [other]), 'Match the velocity of something that the scanner does not show now')
  assert.match(refusalText({ reason: 'in-the-way', contactId: other.id }, [other]), /within 500 m of Flying Scout A1C/)
})

test('a program that started shows with the ship, a queued one with the queue, and each happens once', async () => {
  const server = new SampleServer()
  let id = 0
  const requests = new ShipRequests(server, () => `operation-${++id}`), burn = { kind: 'burn', mode: 'ahead', percent: 10, ticks: 1200 } as const
  server.scout = { ...server.scout, posture: 'seated', closed: true, positionM: at, flight }
  server.publish()
  requests.send({ kind: 'forecast-free', program: burn }, 'Planned.')
  await settle()
  assert.deepEqual([planOf(requests.state())!.program, requests.state().message], [burn, 'Planned.'])
  // The answer to a start is lost. The page claims nothing, and learns of the one start after it is back.
  server.network = 'lose'
  requests.send({ kind: 'start-free', program: burn, shipRevision: server.self!.ship!.revision }, 'Started.')
  await settle()
  assert.deepEqual([requests.state().phase, planOf(requests.state())], ['unanswered', undefined])
  server.reconnect()
  await settle()
  assert.deepEqual([requests.state().phase, requests.state().message, server.self!.ship!.autopilot!.active!.id], ['done', 'Started.', 'operation-2'])
  requests.send({ kind: 'queue-free', program: { kind: 'capture' }, start: 'next', queueRevision: '0' }, 'Queued.')
  await settle()
  assert.deepEqual([requests.state().message, requests.state().self!.ship!.autopilot!.queue.length], ['Queued.', 1])
  requests.send({ kind: 'drop-queued', queueRevision: '0' }, 'Dropped.')
  await settle()
  assert.match(requests.state().message, /flight queue changed first/)
  server.freeRefusal = { reason: 'no-way-back' }
  requests.send({ kind: 'forecast-free', program: burn }, 'Planned.')
  await settle()
  assert.deepEqual([requests.state().phase, planOf(requests.state())], ['refused', undefined])
  assert.match(requests.state().message, /way back/)
})
