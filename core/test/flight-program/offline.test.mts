import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { localClient, openOffline, seedQualificationRegion, vacuum } from './offline-fixture.mts'
import { seedOfflineShip, type OfflinePublication } from './offline.mts'

const fuel = [{ id: 'low', yieldQ: 250, remainingQ: 250 }, { id: 'high', yieldQ: 700, remainingQ: 700 }]
const seed = { velocityMps: [2, 0, 0] as const, reserveQ: 2400, fuel,
  program: { value: { kind: 'burn', mode: 'ahead', percent: 10, ticks: 3 } as const, budgetQ: 1800, startTick: 2 } }
const total = (state: { freeQ: number; safetyQ: number; reservations: readonly { remainingQ: number }[] }) =>
  state.freeQ + state.safetyQ + state.reservations.reduce((sum, item) => sum + item.remainingQ, 0)

async function fixture(t: TestContext) {
  const client = localClient()
  const name = 'salimon_offline_' + randomUUID().replaceAll('-', '')
  const db = client.db(name)
  t.after(async () => { try { await db.dropDatabase() } finally { await client.close() } })
  const hello = await db.command({ hello: 1 })
  assert.ok(hello.setName && hello.isWritablePrimary)

  async function initialize(region: string, publication = vacuum, options: Parameters<typeof seedOfflineShip>[3] = seed) {
    await seedQualificationRegion(db, region, 0)
    await seedOfflineShip(db, region, publication, options)
  }
  async function open(region: string, clock: { ms: number }, publication = vacuum) {
    const connection = localClient()
    t.after(() => connection.close())
    const runner = openOffline(connection.db(name), region, clock, publication)
    assert.equal((await runner.authority.recover()).kind, 'active')
    return runner.ship
  }
  return { db, name, initialize, open }
}

test('connected and disconnected use the same ticks, exact whole-item energy and fabrication', async t => {
  const { initialize, open } = await fixture(t)
  await initialize('online')
  await initialize('offline')
  const clock = { ms: 0 }
  const online = await open('online', clock), offline = await open('offline', clock)
  for (let tick = 1; tick <= 8; tick++) {
    clock.ms = Math.ceil(tick * 1000 / 60)
    const a = await online.pulse(true), b = await offline.pulse(tick < 3)
    assert.equal(a.kind, 'committed')
    assert.deepEqual(a, b)
    if (tick === 1) {
      assert.equal(a.state.activeFuel, 'high')
      assert.equal(a.state.fuel.find(item => item.id === 'high')?.remainingQ, 400)
    }
  }
  const result = await offline.reconnect()
  assert.equal(result.kind, 'current')
  const state = result.state
  assert.equal(state.tick, 8)
  assert.ok(Math.abs(state.authority.flight.epochS - 8 / 60) < 1e-14)
  assert.equal(state.spentQ, 2400)
  assert.equal(state.generatedQ, 950)
  assert.equal(total(state.authority.power), 2400 + state.generatedQ - state.spentQ)
  assert.equal(state.fuel.length, 0)
  assert.equal(state.fabrication, 3)
  assert.equal(state.tray, 1)
  assert.deepEqual(state.events.map(({ id, tick }) => [id, tick]),
    [['program-1:started', 2], ['fixture-fabricator:fabricated', 3], ['program-1:completed', 4]])
  t.diagnostic('online/offline position, velocity, queue, outcomes and energy matched exactly across 8 ticks')
})

test('funded thruster wear and cutoff match across separate connected and offline clock owners', async t => {
  const { initialize, open } = await fixture(t)
  const publication: OfflinePublication = { ...vacuum, thruster: {
    id: 'fixture-thruster', kind: 'thruster', baseDurability: '3/2', wearPerUnit: '1/600',
  } }
  await initialize('wear-online', publication)
  await initialize('wear-offline', publication)
  const clock = { ms: 0 }
  const online = await open('wear-online', clock, publication), offline = await open('wear-offline', clock, publication)
  for (let tick = 1; tick <= 5; tick++) {
    clock.ms = Math.ceil(tick * 1000 / 60)
    const a = await online.pulse(true), b = await offline.pulse(false)
    assert.equal(a.kind, 'committed')
    assert.deepEqual(a, b)
    assert.equal(a.state.authority.thruster?.durability, tick === 1 ? '3/2' : tick === 2 ? '1/2' : '0/1')
  }
  const stored = await offline.reconnect()
  assert.equal(stored.kind, 'current')
  assert.equal(stored.state.authority.queue[0]?.interrupted, true)
  assert.equal(stored.state.events.filter(event => event.kind === 'interrupted').length, 1)
  assert.equal(stored.state.spentQ, 900 + 600) // funded propulsion and the existing fabrication fixture
  assert.equal(total(stored.state.authority.power), 2400 + stored.state.generatedQ - stored.state.spentQ)
  assert.deepEqual(await offline.pulse(false), stored)
})

test('unauthorized disconnect coasts, and power shortage records one interruption without silent restart', async t => {
  const { initialize, open } = await fixture(t)
  const local = { ...vacuum, offlineAuthorized: false }
  await initialize('held', local)
  await initialize('shortage', vacuum, { ...seed, program: { ...seed.program, budgetQ: 650 } })
  const clock = { ms: 0 }
  const held = await open('held', clock, local), shortage = await open('shortage', clock)
  for (let tick = 1; tick <= 7; tick++) {
    clock.ms = Math.ceil(tick * 1000 / 60)
    assert.equal((await held.pulse(tick < 3 || tick > 5)).kind, 'committed')
    assert.equal((await shortage.pulse(false)).kind, 'committed')
  }
  const heldResult = await held.reconnect(), shortResult = await shortage.reconnect()
  assert.equal(heldResult.kind, 'current')
  assert.equal(shortResult.kind, 'current')
  const heldState = heldResult.state, shortState = shortResult.state
  assert.equal(heldState.requiresAuthorization, true)
  assert.equal(heldState.authority.queue[0]?.elapsed, 1)
  assert.equal(shortState.authority.queue[0]?.interrupted, true)
  assert.equal(shortState.authority.queue[0]?.elapsed, 1)
  assert.deepEqual(heldState.authority.flight, shortState.authority.flight)
  assert.equal(shortState.events.filter(event => event.kind === 'interrupted').length, 1)
  assert.equal(shortState.events.some(event => event.id === 'program-1:completed'), false)
  assert.equal(shortState.spentQ, 1200)
  assert.equal(total(shortState.authority.power), 2400 + shortState.generatedQ - 1200)
  assert.equal(shortState.tray, 1)
})

test('fabrication pauses in blackout and resumes from whole-unit generation on later ticks', async t => {
  const { initialize, open } = await fixture(t)
  await initialize('blackout', vacuum, { velocityMps: [0, 0, 0], reserveQ: 0, fuel })
  const clock = { ms: 0 }
  const ship = await open('blackout', clock)
  clock.ms = 17
  const first = await ship.pulse(false)
  assert.equal(first.kind, 'committed')
  assert.equal(first.state.fabrication, 0)
  assert.equal(first.state.spentQ, 0)
  assert.equal(first.state.generatedQ, 300)
  assert.deepEqual(first.state.events, [])
  for (const ms of [34, 50, 67, 84]) {
    clock.ms = ms
    assert.equal((await ship.pulse(false)).kind, 'committed')
  }
  const done = await ship.reconnect()
  assert.equal(done.kind, 'current')
  assert.equal(done.state.tray, 1)
  assert.equal(done.state.spentQ, 600)
  assert.equal(done.state.generatedQ, 950)
  assert.equal(total(done.state.authority.power), 350)
  assert.equal(done.state.events.filter(item => item.kind === 'fabricated').length, 1)
})

test('a process exit after commit recovers without replaying a completed program from an older clock checkpoint', async t => {
  const { name, initialize, open } = await fixture(t)
  await initialize('crash', vacuum, { ...seed, program: {
    ...seed.program, budgetQ: 600, value: { ...seed.program.value, ticks: 1 },
  } })
  const worker = fork(fileURLToPath(new URL('./offline-crash.mts', import.meta.url)), [name], {
    execArgv: ['--experimental-strip-types'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  t.after(() => { if (worker.exitCode === null && !worker.killed) worker.kill() })
  const [code] = await once(worker, 'exit')
  assert.equal(code, 71)

  const clock = { ms: 2100 }
  const recovered = await open('crash', clock)
  const before = await recovered.reconnect()
  assert.equal(before.kind, 'current')
  assert.equal(before.state.tick, 2)
  assert.equal(before.state.authority.queue.length, 0)
  for (const ms of [2117, 2134]) {
    clock.ms = ms
    assert.deepEqual(await recovered.pulse(false), before)
  }
  clock.ms = 2150
  assert.equal((await recovered.pulse(false)).kind, 'committed')
  const after = await recovered.reconnect()
  assert.equal(after.kind, 'current')
  assert.equal(after.state.tick, 3)
  assert.equal(after.state.events.filter(event => event.id === 'program-1:completed').length, 1)
  assert.deepEqual(after.state.authority.flight.velocityMps, before.state.authority.flight.velocityMps)
  assert.equal(after.state.spentQ - before.state.spentQ, 200) // only the fabrication tick
})

const hazard = (lethalBodyId?: string): OfflinePublication => ({
  ...vacuum, lethalBodyId,
  source: { ...vacuum.source, id: 'fixture-hazard', bodies: [{
    id: 'hazard', muM3PerS2: 1e-12, radiusM: 1, centerAtEpochM: [2, 0, 0], velocityMps: [0, 0, 0], terrain: [],
  }] },
  expected: { ...vacuum.expected, id: 'fixture-hazard', bodyIds: ['hazard'] },
})

test('offline coast collision commits one terminal event and cannot revive on reconnect', async t => {
  const { initialize, open } = await fixture(t)
  const publication = hazard('hazard')
  const input = { velocityMps: [70, 0, 0] as const, reserveQ: 1000, fuel: [] }
  await initialize('collision', publication, input)
  await initialize('unclassified', hazard(), input)
  const clock = { ms: 0 }
  const ship = await open('collision', clock, publication)
  const ambiguous = await open('unclassified', clock, hazard())
  clock.ms = 17
  const hit = await ship.pulse(false)
  assert.equal(hit.kind, 'committed')
  assert.equal(hit.state.terminal?.bodyId, 'hazard')
  assert.ok(Math.abs(hit.state.terminal!.flight.positionM[0] - 1) < 1e-12)
  assert.equal(hit.state.spentQ, 0)
  assert.equal(hit.state.generatedQ, 0)
  assert.deepEqual(hit.state.events, [{ id: 'ship:destroyed', tick: 1, kind: 'destroyed' }])
  assert.deepEqual(await ambiguous.pulse(false), { kind: 'suspended', reason: 'unsafe' })

  clock.ms = 2200
  const restarted = await open('collision', clock, publication)
  assert.deepEqual(await restarted.reconnect(), { kind: 'current', state: hit.state })
  clock.ms = 2217
  assert.deepEqual(await restarted.pulse(false), { kind: 'current', state: hit.state })
})

test('recovery and advancement reject missing, malformed, stale or mismatched evidence', async t => {
  const { db, initialize, open } = await fixture(t)
  const limited = { ...vacuum, source: { ...vacuum.source, validThroughS: .02 } }
  await initialize('limited', limited)
  await initialize('damaged')
  const clock = { ms: 0 }
  const ship = await open('limited', clock, limited)
  const damaged = await open('damaged', clock)
  assert.throws(() => openOffline(db, 'limited', clock, { ...vacuum, expected: { ...vacuum.expected, bodyIds: ['missing'] } }))
  assert.deepEqual(await openOffline(db, 'limited', clock, vacuum).ship.reconnect(), { kind: 'suspended', reason: 'unsafe' })
  clock.ms = 17
  assert.equal((await ship.pulse(false)).kind, 'committed')
  const last = await ship.reconnect()
  clock.ms = 34
  assert.deepEqual(await ship.pulse(false), { kind: 'suspended', reason: 'unsafe' })
  assert.deepEqual(await ship.reconnect(), last)
  const records = db.collection<{ _id: string }>('qualification_offline_ship')
  await records.updateOne({ _id: 'damaged' }, { $set: { 'state.authority.flight.massKg': 17 } })
  assert.deepEqual(await damaged.reconnect(), { kind: 'suspended', reason: 'unsafe' })
  await records.deleteOne({ _id: 'damaged' })
  assert.deepEqual(await damaged.reconnect(), { kind: 'suspended', reason: 'unsafe' })
  clock.ms = 30_000
  assert.deepEqual(await ship.pulse(false), { kind: 'suspended', reason: 'clock' })
  assert.deepEqual(await ship.reconnect(), last)
})
