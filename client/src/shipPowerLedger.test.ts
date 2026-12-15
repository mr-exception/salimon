import assert from 'node:assert/strict'
import test from 'node:test'
import { allocatePowerTick, configureSafetyReserve, releaseFlight, reserveFlight } from './flightPhysics/powerLedger.ts'
import type { PowerLedger, PowerRequest } from './flightPhysics/powerLedger.ts'

const initial: PowerLedger = {
  version: 1, revision: 0, capacityQ: 100, safetyTargetQ: 20,
  freeQ: 60, safetyQ: 20, reservations: [],
}
const dark = { maxWatts: 0, availableQ: 0 }
const request = (consumerId: string, watts: number,
  options: Partial<Pick<PowerRequest, 'eligibility' | 'priority' | 'shortage'>> = {}): PowerRequest => ({
  consumerId, watts, eligibility: 'ordinary', priority: 0, shortage: 'degrade', ...options,
})
const total = (state: PowerLedger) =>
  state.freeQ + state.safetyQ + state.reservations.reduce((sum, item) => sum + item.remainingQ, 0)

test('raising and releasing the protected target never reallocates flight reservations', () => {
  const reserved = reserveFlight(initial, 0, 'flight', 50).state
  const raised = configureSafetyReserve(reserved, 1, 40)
  assert.deepEqual([raised.freeQ, raised.safetyQ, raised.safetyTargetQ], [0, 30, 40])
  assert.deepEqual(raised.reservations, reserved.reservations)
  assert.throws(() => configureSafetyReserve(raised, 1, 0), /Stale/)
  assert.throws(() => configureSafetyReserve(raised, 2, 101), /Invalid/)
  const refilled = allocatePowerTick(raised, 2, [request('ordinary', 1)], { maxWatts: 15, availableQ: 15 })
  assert.equal(refilled.spentQ, 0)
  assert.deepEqual([refilled.state.freeQ, refilled.state.safetyQ], [5, 40])
  const released = configureSafetyReserve(refilled.state, 3, 0)
  assert.deepEqual([released.freeQ, released.safetyQ, released.safetyTargetQ], [45, 0, 0])
  assert.equal(total(released), total(initial) + 15)
})

test('critical draw precedes configured priorities, then stable IDs; pause and degrade conserve quanta', () => {
  const requests = [
    request('zeta', 6, { priority: 1 }), request('life', 30, { eligibility: 'critical', priority: 99 }),
    request('alpha', 25, { priority: 1, shortage: 'pause' }), request('work', 10),
    request('beta', 16, { priority: 1 }),
  ]
  const result = allocatePowerTick(initial, 0, requests, dark)
  assert.deepEqual(result, allocatePowerTick(initial, 0, [...requests].reverse(), dark))
  assert.deepEqual(result.grants.map(({ consumerId, fundedQ }) => [consumerId, fundedQ]),
    [['life', 30], ['work', 10], ['alpha', 0], ['beta', 16], ['zeta', 4]])
  assert.equal(result.spentQ, 60)
  assert.equal(total(result.state), total(initial) - result.spentQ)
  assert.equal(result.state.safetyQ, 20)
})

test('critical and emergency eligibility cannot spend flight escrow; cancellation returns only unspent quanta', () => {
  const accepted = reserveFlight(initial, 0, 'program', 40)
  assert.equal(accepted.kind, 'accepted')
  assert.equal(total(accepted.state), total(initial))
  const demands = [
    request('critical', 35, { eligibility: 'critical' }),
    request('life', 16, { eligibility: 'life-support', priority: 1 }),
    request('emergency', 8, { eligibility: 'emergency' }),
    request('program', 13, { eligibility: 'flight' }),
    request('unreserved', 10, { eligibility: 'flight' }),
    request('fabricator', 5),
  ]
  const tick = allocatePowerTick(accepted.state, 1, demands, dark)
  assert.deepEqual(tick, allocatePowerTick(JSON.parse(JSON.stringify(accepted.state)), 1, demands, dark))
  assert.deepEqual(tick.grants.map(({ consumerId, fromFreeQ, fromSafetyQ, fromFlightQ }) =>
    [consumerId, fromFreeQ, fromSafetyQ, fromFlightQ]), [
    ['critical', 20, 0, 0], ['life', 0, 16, 0], ['emergency', 0, 4, 0],
    ['fabricator', 0, 0, 0], ['program', 0, 0, 13], ['unreserved', 0, 0, 0],
  ])
  assert.equal(total(tick.state), 27)
  assert.equal(total(tick.state), total(accepted.state) - tick.spentQ)
  const cancel = releaseFlight(tick.state, 2, 'program')
  assert.equal(cancel.kind, 'accepted')
  assert.equal(cancel.releasedQ, 27)
  assert.equal(cancel.state.freeQ, 27)
  assert.equal(total(cancel.state), total(tick.state))
  assert.equal(releaseFlight(cancel.state, 3, 'program').state, cancel.state)
  assert.equal(reserveFlight(cancel.state, 3, 'another', 1).state, cancel.state)
})

test('blackout, restart and generation settle exactly and generation refills safety first', () => {
  const blackout = { ...initial, freeQ: 0, safetyQ: 0 }
  const demands = [request('life', 6, { eligibility: 'life-support' })]
  const generate = { maxWatts: 30, availableQ: 25 }
  const first = allocatePowerTick(blackout, 0, demands, generate)
  assert.equal(first.spentQ, 0)
  assert.equal(first.generatedQ, 25)
  assert.equal(first.state.safetyQ, 20)
  assert.equal(first.state.freeQ, 5)
  const second = allocatePowerTick(first.state, 1, demands, generate)
  assert.deepEqual(second, allocatePowerTick(JSON.parse(JSON.stringify(first.state)), 1, demands, generate))
  assert.equal(second.spentQ, 6)
  assert.equal(second.replenishedSafetyQ, 1)
  assert.equal(total(second.state), total(first.state) + second.generatedQ - second.spentQ)
  assert.throws(() => allocatePowerTick(first.state, 0, demands, generate), /Stale/)
  const capped = allocatePowerTick({ ...initial, freeQ: 79 }, 0, [], generate)
  assert.equal(capped.generatedQ, 1)
  assert.equal(total(capped.state), 100)
  assert.equal(allocatePowerTick(capped.state, 1, [], generate).generatedQ, 0)
  assert.equal(allocatePowerTick(blackout, 0, [], { maxWatts: 2, availableQ: 100 }).generatedQ, 2)
  assert.equal(allocatePowerTick(blackout, 0, demands, dark).generatedQ, 0)
})

test('rejected reservations and invalid or duplicate commands leave the snapshot untouched', () => {
  const snapshot = structuredClone(initial)
  assert.equal(reserveFlight(initial, 0, 'oversize', 61).state, initial)
  assert.throws(() => reserveFlight(initial, 0, 'fraction', 1.5), /Invalid/)
  assert.throws(() => allocatePowerTick(initial, 0, [request('dup', 2), request('dup', 3)], dark), /duplicate/)
  assert.throws(() => allocatePowerTick(initial, 0, [], { maxWatts: Infinity, availableQ: 4 }), /Invalid/)
  assert.throws(() => allocatePowerTick({ ...initial, freeQ: 81 }, 0, [], dark), /Invalid/)
  assert.deepEqual(initial, snapshot)
  const reserved = reserveFlight(initial, 0, 'done', 3).state
  assert.equal(reserveFlight(reserved, 1, 'done', 1).state, reserved)
  const settled = allocatePowerTick(reserved, 1, [request('done', 4, { eligibility: 'flight' })], dark)
  assert.equal(settled.grants[0]!.fundedQ, 3)
  assert.equal(settled.state.freeQ, 57)
  assert.equal(settled.state.safetyQ, 20)
  const completed = releaseFlight(settled.state, 2, 'done')
  assert.equal(completed.kind, 'accepted')
  assert.equal(completed.releasedQ, 0)
})
