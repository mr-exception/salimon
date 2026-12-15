import assert from 'node:assert/strict'
import test from 'node:test'
import { vacuumFixture, vacuumReference } from '../../../client/src/flightPhysics/fixtures.ts'
import { createFlightKernel, lightSpeedMps } from '../../../client/src/flightPhysics/kernel.ts'
import type { PowerLedger } from '../../../client/src/flightPhysics/powerLedger.ts'
import { dot, length, normal, sub, type Vec3 } from '../../../client/src/math.ts'
import { FlightProgramAuthority, ratings, type Program, type TickReceipt } from './authority.mts'
import { freshModule, moduleCondition, type ModuleDefinition } from '../../../client/src/moduleProgression.ts'

const owner = 'synthetic-pilot'
const massKg = 100
const inertial = 'local-inertial'
const targetVelocity: Vec3 = [0, 2, 3]
const create = (velocityMps: Vec3 = [0, 0, 0], freeQ = 3_000_000) => {
  const power: PowerLedger = {
    version: 1, revision: 0, capacityQ: 3_100_000, freeQ,
    safetyTargetQ: 100, safetyQ: 100, reservations: [],
  }
  return new FlightProgramAuthority(owner, createFlightKernel(vacuumFixture, vacuumReference),
    { tick: 0, power, flight: { frameId: inertial, epochS: 0, positionM: [0, 0, 0], velocityMps, massKg } },
    new Map([['moving', targetVelocity]]))
}

const enqueue = (authority: FlightProgramAuthority, requestId: string, program: Program,
  budgetQ: number, startTick = authority.snapshot().tick + 1) => authority.dispatch({
  actor: owner, expectedRevision: authority.snapshot().revision, requestId,
  intent: { kind: 'enqueue', program, startTick, budgetQ },
})
const command = (authority: FlightProgramAuthority, requestId: string,
  intent: Parameters<FlightProgramAuthority['dispatch']>[0]['intent']) => authority.dispatch({
  actor: owner, expectedRevision: authority.snapshot().revision, requestId, intent,
})
const tick = (authority: FlightProgramAuthority) => authority.advance({
  kind: 'active', tick: String(authority.snapshot().tick + 1),
})!
const near = (actual: number, expected: number, tolerance = 1e-10) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`)
const total = (power: PowerLedger) =>
  power.freeQ + power.safetyQ + power.reservations.reduce((sum, reservation) => sum + reservation.remainingQ, 0)

test('paid propulsion wears the installed thruster and reload preserves the exact mid-tick cutoff', () => {
  const definition: ModuleDefinition = { id: 'fixture-thruster', kind: 'thruster', baseDurability: '10500/1', wearPerUnit: '1/1',
    upgrades: { aheadPower: [{ blueprint: 'fixture', multiplier: '3/2', ingredients: { mineral: 1 }, commissioningQ: 1 }] } }
  const initial = create().snapshot()
  const kernel = createFlightKernel(vacuumFixture, vacuumReference)
  const authority = new FlightProgramAuthority(owner, kernel, { ...initial,
    thruster: { ...freshModule(definition), levels: { aheadPower: 1 } } }, undefined, definition)
  assert.equal(enqueue(authority, 'unfunded', { kind: 'burn', mode: 'ahead', percent: 100, ticks: 1 }, 8999).kind, 'accepted')
  const denied = tick(authority)
  assert.equal(denied.linearQ, 0)
  assert.equal(authority.snapshot().thruster?.durability, '10500/1')
  assert.equal(command(authority, 'withdraw-unfunded', { kind: 'cancel', programId: 'unfunded' }).kind, 'accepted')
  assert.equal(enqueue(authority, 'ahead', { kind: 'burn', mode: 'ahead', percent: 100, ticks: 1 }, 9000).kind, 'accepted')
  assert.equal(tick(authority).linearQ, 9000)
  assert.equal(authority.snapshot().thruster?.durability, '1500/1')
  assert.equal(enqueue(authority, 'reverse', { kind: 'burn', mode: 'reverse', percent: 100, ticks: 2 }, 6000).kind, 'accepted')
  const saved = JSON.parse(JSON.stringify(authority.snapshot()))
  assert.throws(() => FlightProgramAuthority.resumeVerified(owner, kernel, {
    ...saved, thruster: { ...saved.thruster, durability: '1/2' },
  }, definition), /whole power quanta/)
  const resumed = FlightProgramAuthority.resumeVerified(owner, kernel, saved, definition)
  const outlook = resumed.forecast(2)
  assert.equal(outlook.wear, '1500/1')
  assert.equal(outlook.spentQ, '1500')
  assert.equal(outlook.firstProgramInterruptionTick, saved.tick + 1)
  assert.equal(outlook.firstShortfallTick, null)
  assert.equal(outlook.durationTicks, null)
  assert.deepEqual(resumed.snapshot(), saved)
  assert.equal(resumed.advance({ kind: 'suspended' }), undefined)
  assert.equal(resumed.advance({ kind: 'active', tick: String(saved.tick) }), undefined)
  assert.deepEqual(resumed.snapshot(), saved)
  const crossing = tick(authority)
  assert.deepEqual(outlook.receipts[0], crossing)
  assert.deepEqual(tick(resumed), crossing)
  assert.equal(crossing.status, 'interrupted')
  assert.equal(crossing.linearQ, 1500)
  near(crossing.flight.velocityMps[0], 1.25)
  near(crossing.flight.positionM[0], 0.0125 + 0.5 / 60 * (1.5 + 1.25) / 2 + 0.5 / 60 * 1.25)
  assert.deepEqual(resumed.snapshot(), authority.snapshot())
  assert.equal(total(saved.power) - total(resumed.snapshot().power), 1500)
  assert.deepEqual(moduleCondition(definition, resumed.snapshot().thruster!), { operational: false, warning: 'broken' })
  const afterCutoff = resumed.forecast(2)
  assert.equal(afterCutoff.firstProgramInterruptionTick, null)
  assert.equal(afterCutoff.durationTicks, null)
  assert.equal(afterCutoff.wear, '0/1')
  const coast = tick(resumed)
  assert.equal(coast.linearQ, 0)
  assert.deepEqual(coast.flight.velocityMps, crossing.flight.velocityMps)
})

test('owner reserve changes compete with flight admission on the same revision', async () => {
  const authority = create(undefined, 20)
  const release = { actor: owner, requestId: 'release-safety', expectedRevision: 0,
    intent: { kind: 'configure-reserve', targetQ: 0 } as const }
  assert.deepEqual(authority.dispatch({ ...release, actor: 'passenger' }), { kind: 'rejected', reason: 'authority' })
  const reserve = { actor: owner, requestId: 'flight', expectedRevision: 0, intent: {
    kind: 'enqueue', program: { kind: 'burn', mode: 'ahead', percent: 1, ticks: 1 }, startTick: 1, budgetQ: 60,
  } } as const
  const results = await Promise.all([release, reserve].map(command => Promise.resolve().then(() => authority.dispatch(command))))
  assert.deepEqual(results.map(result => result.kind), ['accepted', 'rejected'])
  assert.deepEqual(results[1], { kind: 'rejected', reason: 'stale' })
  assert.deepEqual(authority.dispatch(release), { kind: 'rejected', reason: 'duplicate' })
  assert.equal(authority.dispatch({ ...reserve, expectedRevision: 1 }).kind, 'accepted')
  assert.equal(total(authority.snapshot().power), 120)
  assert.equal(authority.snapshot().power.safetyQ, 0)
})

test('bounded outlook tracks finite generation, emergency reserve and power endurance without writing', () => {
  const authority = create(undefined, 0)
  const opening = authority.snapshot()
  const requests = [
    { consumerId: 'emergency', watts: 60, priority: 0, eligibility: 'emergency', shortage: 'pause' },
    { consumerId: 'fabricator', watts: 1, priority: 1, eligibility: 'ordinary', shortage: 'pause' },
  ] as const
  const generation = { maxWatts: 20, availableQ: 30 }
  const outlook = authority.forecast(3, { auxiliary: requests, generation })
  assert.equal(outlook.firstShortfallTick, 1)
  assert.equal(outlook.fullyFundedTicks, 0)
  assert.equal(outlook.minimumSafetyQ, 0)
  assert.equal(outlook.spentQ, '120')
  assert.equal(outlook.generatedQ, '30')
  assert.equal(outlook.remainingGenerationQ, 0)
  assert.equal(total(outlook.endingPower), 10)
  assert.deepEqual(authority.snapshot(), opening)
  let fuelQ = generation.availableQ
  for (const expected of outlook.receipts) {
    const actual = authority.advance({ kind: 'active', tick: String(expected.tick) }, {
      auxiliary: requests, generation: { ...generation, availableQ: fuelQ },
    })!
    assert.deepEqual(actual, expected)
    fuelQ -= actual.generatedQ
  }
  assert.deepEqual(authority.snapshot().power, outlook.endingPower)
})

test('outlook refreshes from actual queue and mass and marks an unqualified trajectory step', () => {
  const authority = create()
  assert.equal(authority.forecast(2).durationTicks, 0)
  assert.equal(enqueue(authority, 'burn-one', { kind: 'burn', mode: 'ahead', percent: 100, ticks: 1 }, 6000).kind, 'accepted')
  const light = authority.forecast(2)
  assert.equal(light.durationTicks, 1)
  const state = authority.snapshot()
  const heavy = FlightProgramAuthority.resumeVerified(owner, createFlightKernel(vacuumFixture, vacuumReference),
    { ...state, flight: { ...state.flight, massKg: state.flight.massKg * 2 } }).forecast(2)
  assert.equal(heavy.massKg, 2 * light.massKg)
  assert.equal(heavy.spentQ, light.spentQ)
  near(heavy.receipts[0]!.flight.velocityMps[0], light.receipts[0]!.flight.velocityMps[0] / 2)
  const restricted = createFlightKernel({ ...vacuumFixture, validThroughS: .025 }, vacuumReference)
  const limited = FlightProgramAuthority.resumeVerified(owner, restricted, state).forecast(2)
  assert.equal(limited.projectedTicks, 1)
  assert.equal(limited.trajectory, 'unqualified-step')
})

test('one owner and revision admit just one concurrent intent; schedules and forecast use the same queue', async () => {
  const authority = create()
  const request = {
    actor: owner, expectedRevision: 0, requestId: 'scheduled',
    intent: { kind: 'enqueue', startTick: 3, budgetQ: 10_000,
      program: { kind: 'burn', mode: 'ahead', percent: 50, ticks: 2 } },
  } as const
  assert.deepEqual(authority.dispatch({ ...request, actor: 'another' }), { kind: 'rejected', reason: 'authority' })
  const results = await Promise.all([request, { ...request, requestId: 'competing' }].map(command =>
    Promise.resolve().then(() => authority.dispatch(command))))
  assert.deepEqual(results, [{ kind: 'accepted', revision: 1 }, { kind: 'rejected', reason: 'stale' }])
  const reserved = authority.snapshot()
  assert.deepEqual(authority.dispatch(request), { kind: 'rejected', reason: 'duplicate' })
  const invalid = { kind: 'burn', mode: 'reverse', percent: 101 } as const
  assert.deepEqual(enqueue(authority, 'invalid', invalid, 100), { kind: 'rejected', reason: 'invalid' })
  assert.deepEqual(authority.snapshot(), reserved)
  assert.equal(enqueue(authority, 'coast', { kind: 'coast', ticks: 2 }, 0).kind, 'accepted')
  // Queued starts do not overtake an earlier controller.
  const before = authority.snapshot()
  assert.equal(authority.advance({ kind: 'suspended' }), undefined)
  assert.equal(authority.advance({ kind: 'active', tick: '2' }), undefined)
  const preview = authority.preview(6)
  assert.deepEqual(authority.snapshot(), before)
  const measured = Array.from({ length: 6 }, () => tick(authority))
  assert.deepEqual(measured, preview)
  assert.deepEqual(measured.map(result => [result.status, result.programId, result.linearQ]), [
    ['waiting', 'scheduled', 0], ['waiting', 'scheduled', 0],
    ['running', 'scheduled', 3000], ['completed', 'scheduled', 3000],
    ['running', 'coast', 0], ['completed', 'coast', 0],
  ])
  assert.equal(measured[3]!.releasedQ, 4000)
  near(measured[3]!.flight.velocityMps[0], 1)
  near(measured[5]!.flight.positionM[0], 3 / 60)
  assert.equal(total(before.power) - total(authority.snapshot().power), 6000)
  const after = authority.snapshot()
  assert.equal(authority.advance({ kind: 'active', tick: '6' }), undefined)
  assert.deepEqual(authority.snapshot(), after)
})

test('Ahead and Reverse use their own ratings, and aligned braking never rotates', () => {
  const thrust = create()
  assert.equal(enqueue(thrust, 'ahead', { kind: 'burn', mode: 'ahead', percent: 100, ticks: 1 }, 6000).kind, 'accepted')
  assert.equal(enqueue(thrust, 'reverse', { kind: 'burn', mode: 'reverse', percent: 100, ticks: 1 }, 3000).kind, 'accepted')
  assert.equal(enqueue(thrust, 'zero', { kind: 'burn', mode: 'ahead', percent: 0, ticks: 1 }, 0).kind, 'accepted')
  const [ahead, reverse, coast] = [tick(thrust), tick(thrust), tick(thrust)]
  assert.deepEqual([ahead.mode, ahead.linearQ, reverse.mode, reverse.linearQ], ['ahead', ratings.ahead, 'reverse', ratings.reverse])
  assert.equal(coast.linearQ, 0)
  near(coast.flight.velocityMps[0], 0.5)

  const authority = create([2.2037, 0, 0])
  assert.equal(enqueue(authority, 'brake', { kind: 'brake' }, 30_000).kind, 'accepted')
  const receipts = Array.from({ length: 7 }, () => tick(authority))
  for (const action of receipts) {
    assert.equal(action.angularQ, 0)
    assert.deepEqual(action.rotation.heading, [1, 0, 0])
    assert.ok(action.flight.velocityMps[0] >= -1e-10)
    if (action.linearQ) assert.equal(action.mode, 'reverse')
  }
  assert.ok(length(receipts[6]!.flight.velocityMps) < 1 / (60 * massKg) + 1e-10)
  assert.equal(authority.snapshot().queue.length, 0)
})

test('lateral relative velocity matching pays 3D acceleration and braking before thrust', () => {
  const authority = create([0.45, 0, 0])
  const relative: Vec3 = [0, -0.25, 0.15]
  assert.equal(enqueue(authority, 'match', { kind: 'match', targetId: 'moving', relativeMps: relative }, 800_000).kind, 'accepted')
  const initial = authority.snapshot()
  const forecast = authority.preview(350)
  const measured = Array.from({ length: forecast.length }, () => tick(authority))
  assert.deepEqual(measured, forecast)
  const firstLinear = measured.findIndex(receipt => receipt.linearQ > 0)
  assert.ok(firstLinear > 1)
  const turn = measured.slice(0, firstLinear)
  assert.ok(turn.every(receipt => receipt.angularQ > 0 && receipt.linearQ === 0))
  assert.ok(length(turn[0]!.rotation.omega) < length(turn[5]!.rotation.omega))
  assert.ok(length(turn.at(-2)!.rotation.omega) > 0)
  near(length(turn.at(-1)!.rotation.omega), 0)
  const desired: Vec3 = [0, 1.75, 3.15]
  const correction = normal(sub(desired, initial.flight.velocityMps))
  const final = authority.snapshot()
  near(Math.abs(dot(final.rotation.heading, correction)), 1)
  assert.ok(length(sub(desired, final.flight.velocityMps)) < 1 / (60 * massKg) + 1e-10)
  for (const receipt of measured.slice(firstLinear)) {
    assert.ok(dot(sub(desired, receipt.flight.velocityMps), correction) >= -1e-10)
  }
  assert.ok(measured.some(receipt => receipt.status === 'completed'))
  assert.equal(total(initial.power) - total(final.power),
    measured.reduce((sum, receipt) => sum + receipt.angularQ + receipt.linearQ, 0))
})

test('unfunded rotation and burns stop, preserve inertia, and require explicit funded restart', () => {
  const authority = create([1, 0, 0], 25_000)
  assert.equal(enqueue(authority, 'continuous', { kind: 'burn', mode: 'ahead', percent: 100 }, 6500).kind, 'accepted')
  assert.equal(tick(authority).linearQ, 6000)
  assert.equal(enqueue(authority, 'following', { kind: 'coast', ticks: 1 }, 0).kind, 'accepted')
  const prior = authority.snapshot()
  const stopped = tick(authority)
  assert.equal(stopped.status, 'interrupted')
  assert.equal(stopped.linearQ, 0)
  assert.deepEqual(stopped.flight.velocityMps, prior.flight.velocityMps)
  assert.ok(stopped.flight.positionM[0] > prior.flight.positionM[0])
  assert.equal(total(authority.snapshot().power), total(prior.power))
  const interrupted = authority.snapshot()
  assert.deepEqual(command(authority, 'too-much', { kind: 'restart', programId: 'continuous', budgetQ: 99_999 }),
    { kind: 'rejected', reason: 'budget' })
  assert.deepEqual(authority.snapshot(), interrupted)
  assert.equal(tick(authority).programId, 'continuous')
  assert.equal(command(authority, 'resume', { kind: 'restart', programId: 'continuous', budgetQ: 6500 }).kind, 'accepted')
  const request = { actor: owner, expectedRevision: authority.snapshot().revision, requestId: 'resume',
    intent: { kind: 'restart', programId: 'continuous', budgetQ: 6500 } } as const
  assert.deepEqual(authority.dispatch(request), { kind: 'rejected', reason: 'duplicate' })
  assert.equal(tick(authority).linearQ, 6000)
  const beforeCancel = authority.snapshot()
  assert.equal(command(authority, 'cancel', { kind: 'cancel', programId: 'continuous' }).kind, 'accepted')
  const afterCancel = authority.snapshot()
  assert.equal(afterCancel.power.freeQ - beforeCancel.power.freeQ, 500)
  assert.deepEqual(afterCancel.flight, beforeCancel.flight)
  assert.deepEqual(afterCancel.rotation, beforeCancel.rotation)
  const following = tick(authority)
  assert.equal(following.linearQ, 0)
  assert.equal(following.programId, 'following')
  assert.equal(total(afterCancel.power), 25_100 - 12_000)

  assert.equal(enqueue(authority, 'empty-turn', { kind: 'orient', direction: [0, 1, 1] }, 0).kind, 'accepted')
  const angularStop = tick(authority)
  assert.equal(angularStop.status, 'interrupted')
  assert.equal(angularStop.angularQ, 0)
  assert.deepEqual(angularStop.rotation.heading, [1, 0, 0])
})

test('canceling a paid orientation keeps angular momentum and does not spend again', () => {
  const authority = create()
  assert.equal(enqueue(authority, 'turn', { kind: 'orient', direction: [0, 1, 1] }, 150_000).kind, 'accepted')
  const steps: TickReceipt[] = Array.from({ length: 5 }, () => tick(authority))
  assert.ok(steps.every(result => result.angularQ > 0))
  const before = authority.snapshot()
  assert.ok(length(before.rotation.omega) > 0)
  assert.equal(command(authority, 'cancel', { kind: 'cancel', programId: 'turn' }).kind, 'accepted')
  assert.deepEqual(authority.snapshot().rotation, before.rotation)
  const coasting = tick(authority)
  assert.equal(coasting.angularQ, 0)
  assert.deepEqual(coasting.rotation.omega, before.rotation.omega)
  assert.notDeepEqual(coasting.rotation.heading, before.rotation.heading)
  assert.equal(total(authority.snapshot().power), total(before.power))
  assert.equal(enqueue(authority, 'finish', { kind: 'orient', direction: [0, 1, 1] }, 250_000).kind, 'accepted')
  const finish = Array.from({ length: 300 }, () => tick(authority))
  assert.ok(finish.some(result => result.status === 'completed'))
  near(dot(authority.snapshot().rotation.heading, normal([0, 1, 1])), 1)
  near(length(authority.snapshot().rotation.omega), 0)
})

test('a kernel-rejected sublight step never publishes progress or a debit', () => {
  const authority = create([lightSpeedMps - 0.1, 0, 0])
  assert.equal(enqueue(authority, 'too-fast', { kind: 'burn', mode: 'ahead', percent: 100, ticks: 1 }, 6000).kind, 'accepted')
  const before = authority.snapshot()
  assert.deepEqual(authority.preview(1), [])
  assert.equal(authority.advance({ kind: 'active', tick: '1' }), undefined)
  assert.deepEqual(authority.snapshot(), before)
})
