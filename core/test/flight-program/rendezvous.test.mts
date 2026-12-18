import assert from 'node:assert/strict'
import { test } from 'node:test'
import { length, rotateVector, type Vec3 } from '../../../client/src/math.ts'
import { freshModule, type ModuleDefinition } from '../../../client/src/moduleProgression.ts'
import { createRelativeFlight, type RelativeFlightState, type RelativeProgram, type TargetSample } from '../../../client/src/flightPhysics/relativeFlight.ts'
import { validatePowerLedger } from '../../../client/src/flightPhysics/powerLedger.ts'

const zero: Vec3 = [0, 0, 0]
const heading: Vec3 = [1, 0, 0]
const up: Vec3 = [0, 1, 0]
const actuator: ModuleDefinition = { id: 'fixture-thrusters', kind: 'thruster', baseDurability: '10000000/1', wearPerUnit: '1/1' }
const actuation = { aheadWatts: 1500, reverseWatts: 900, rotationWatts: 180, torqueNm: 450, maxAngularSpeedRadS: 2,
  priority: 1, module: actuator }
const tuning = { positionGain: 0.8, velocityGain: 1.7, orientationGain: 3, approachSpeedMps: 4, alignmentRad: 0.35,
  positionToleranceM: 0.12, velocityToleranceMps: 0.06, orientationToleranceRad: 0.03, angularVelocityToleranceRadS: 0.03 }
const rendezvous: RelativeProgram = { id: 'rendezvous', kind: 'rendezvous', targetId: 'target:77',
  targetLocalOffsetM: [0, 0, -12], clearanceM: 1 }
const budget = 1_000_000

function initial(positionM: Vec3 = [-32, 0, 0], velocityMps: Vec3 = zero, facing: Vec3 = heading): RelativeFlightState {
  return { tick: 0, flight: { frameId: 'inertial', epochS: 0, positionM, velocityMps, massKg: 100 },
    rotation: { heading: facing, up, omega: zero }, inertiaKgM2: 100, hullRadiusM: 1, actuator: freshModule(actuator),
    power: { version: 1, revision: 0, capacityQ: 2_000_000, freeQ: 1_999_900, safetyQ: 100,
      safetyTargetQ: 100, reservations: [] }, program: null }
}

function target(tick: number, epochS: number, moving = false, rotationRate = 0): TargetSample {
  const omega: Vec3 = [0, rotationRate, 0]
  return { id: 'target:77', tick, epochS, frameId: 'inertial', radiusM: 2,
    positionM: moving ? [40 + 0.6 * epochS + 0.005 * epochS * epochS, 0, 0] : zero,
    velocityMps: moving ? [0.6 + 0.01 * epochS, 0, 0] : zero,
    accelerationMps2: moving ? [0.01, 0, 0] : zero,
    rotation: { heading: rotateVector(heading, omega, epochS), up, omega }, angularAccelerationRadS2: zero }
}

const environment = (lookup: (id: string, tick: number, epochS: number) => TargetSample | null) => ({
  target: lookup, checkEpoch: (epoch: number) => { if (!Number.isFinite(epoch)) throw Error('Fixture epoch unavailable') },
  gravity: () => zero, sweep: () => null,
})
const stationary = environment((_id, tick, epoch) => target(tick, epoch))

test('aligned, misaligned and Reverse rendezvous use the same paid forecast and execution', t => {
  const flight = createRelativeFlight(stationary, actuation, tuning)
  const cases: [Vec3, 1 | -1][] = [[heading, 1], [[0, 0, -1], 1], [[-1, 0, 0], -1]]
  for (const [facing, sign] of cases) {
    const start = initial(undefined, undefined, facing)
    const snapshot = structuredClone(start)
    const plan = flight.forecast(start, rendezvous, budget, 2100)
    assert.equal(plan.feasible, true)
    assert.deepEqual(start, snapshot)
    assert.equal(plan.outcome, 'complete')
    const admitted = flight.admit(start, rendezvous, budget, 2100)
    assert.equal(admitted.feasible, true)
    let state = admitted.state
    for (const expected of plan.trajectory) {
      const actual = flight.step(state, state.tick + 1)
      assert.deepEqual(actual, expected)
      assert.ok(Math.abs(actual.signedWatts) <= (actual.signedWatts < 0 ? actuation.reverseWatts : actuation.aheadWatts))
      assert.ok(actual.rotationalWatts <= actuation.rotationWatts)
      state = actual.state
    }
    const firstBurn = plan.trajectory.find(tick => tick.signedWatts !== 0)!
    assert.equal(Math.sign(firstBurn.signedWatts), sign)
    if (facing[2]) {
      assert.equal(plan.trajectory[0]?.signedWatts, 0)
      assert.ok(plan.trajectory[0]!.rotationalWatts > 0)
    }
    assert.ok(Math.abs(state.flight.positionM[0] + 12) <= 0.122)
    assert.ok(length(state.flight.velocityMps) <= 0.06)
    assert.equal(validatePowerLedger(start.power) - validatePowerLedger(state.power), plan.estimatedQ)
    assert.equal(state.actuator.durability, (10000000 - plan.estimatedQ) + '/1')
    assert.deepEqual(state.power.reservations, [])
    t.diagnostic('rendezvous energy ' + plan.estimatedQ + ' quanta, elapsed ' + state.tick + ' ticks')
  }
})

test('relative velocity uses the transformed moving target sample', () => {
  const env = {
    ...environment((_id, tick, epoch) => {
      const sample = target(tick, epoch, true)
      return { ...sample, frameId: 'offset-chart', positionM: [sample.positionM[0] + 100, 0, 0] }
    }),
    transform(sample: TargetSample, frameId: string): TargetSample {
      assert.equal(sample.frameId, 'offset-chart')
      assert.equal(frameId, 'inertial')
      return { ...sample, frameId, positionM: [sample.positionM[0] - 100, 0, 0] }
    },
  }
  const flight = createRelativeFlight(env, actuation, tuning)
  const plan = flight.forecast(initial(), { ...rendezvous, kind: 'match-velocity' }, budget, 700)
  assert.ok(plan.feasible)
  const end = plan.trajectory.at(-1)!
  assert.ok(Math.abs(end.state.flight.velocityMps[0] - target(end.state.tick, end.state.flight.epochS, true).velocityMps[0]) < 0.062)
  assert.notEqual(end.state.flight.positionM[0], target(end.state.tick, end.state.flight.epochS, true).positionM[0])
})

test('position hold tracks rotation and acceleration within a bounded drift and reports exact energy', t => {
  const flight = createRelativeFlight(environment((_id, tick, epoch) => target(tick, epoch, true, 0.014)),
    actuation, tuning)
  const start = initial([48, 0, 0], [0.6, 0, -0.112])
  const plan = flight.forecast(start, { ...rendezvous, kind: 'hold-position', targetLocalOffsetM: [0, 0, 8] },
    budget, 2400)
  assert.ok(plan.feasible)
  const drift = Math.max(...plan.trajectory.map(item => length(item.errors!.positionM)))
  const end = plan.trajectory.at(-1)!
  assert.ok(drift < 0.35, 'maximum hold error ' + drift)
  assert.ok(plan.trajectory.every(item => item.errors!.clearanceM > 1 && !item.contact))
  assert.equal(validatePowerLedger(start.power) - validatePowerLedger(end.state.power), plan.estimatedQ)
  assert.ok(plan.estimatedQ > 0)
  assert.ok(end.state.program)
  t.diagnostic('40 seconds hold: maximum drift ' + drift.toFixed(5) + ' m, energy ' + plan.estimatedQ + ' quanta')
})

test('target-relative attitude matches heading and roll with bounded angular acceleration', () => {
  const flight = createRelativeFlight(environment((_id, tick, epoch) => {
    const sample = target(tick, epoch, true, 0.18)
    return { ...sample, rotation: { ...sample.rotation, up: [0, -1, 0] } }
  }), actuation, tuning)
  const plan = flight.forecast(initial(), { ...rendezvous, kind: 'match-orientation' }, budget, 1100)
  assert.ok(plan.feasible)
  let previous = zero
  for (const tick of plan.trajectory) {
    assert.equal(tick.signedWatts, 0)
    const omega = tick.state.rotation.omega
    const delta: Vec3 = [omega[0] - previous[0], omega[1] - previous[1], omega[2] - previous[2]]
    assert.ok(length(delta) <= actuation.torqueNm / 100 / 60 + 1e-10)
    previous = omega
  }
  assert.ok(plan.trajectory.at(-1)!.state.rotation.up[1] < -0.999)
})

test('unfunded, worn, stale and lost programs coast and report one explicit outcome', () => {
  const breakage = [
    { reason: 'insufficient-energy', target: target, change: (state: RelativeFlightState) =>
      ({ ...state, power: { ...state.power, reservations: state.power.reservations.map(item => ({ ...item, remainingQ: 0 })) } }) },
    { reason: 'insufficient-capability', target: target, change: (state: RelativeFlightState) =>
      ({ ...state, actuator: { ...state.actuator, durability: '0/1' } }) },
    { reason: 'target-stale', target: (tick: number, epoch: number) => target(tick - 1, epoch),
      change: (state: RelativeFlightState) => state },
    { reason: 'target-lost', target: () => null, change: (state: RelativeFlightState) => state },
    { reason: 'target-lost', target: (tick: number, epoch: number) => ({ ...target(tick, epoch), terminal: true }),
      change: (state: RelativeFlightState) => state },
  ]
  const start = initial(undefined, [0.5, 0, 0])
  const reference = createRelativeFlight(stationary, actuation, tuning)
  const admitted = reference.admit(start, rendezvous, budget, 2100)
  assert.ok(admitted.feasible)
  for (const item of breakage) {
    const flight = createRelativeFlight(environment((_id, tick, epoch) => item.target(tick, epoch)), actuation, tuning)
    const changed = item.change(admitted.state)
    const next = flight.step(changed, 1)
    assert.equal(next.outcome, item.reason)
    assert.equal(next.fundedQ, 0)
    assert.deepEqual(next.state.flight.velocityMps, start.flight.velocityMps)
    assert.equal(next.state.flight.positionM[0], start.flight.positionM[0] + 0.5 / 60)
    assert.deepEqual(next.state.power.reservations, [])
    assert.equal(next.state.program, null)
    assert.equal(flight.step(next.state, 2).outcome, undefined)
  }
  assert.equal(reference.admit(start, rendezvous, 1, 2100).feasible, false)
  assert.throws(() => reference.step(admitted.state, 2), /Invalid relative flight tick/)
})

test('swept target clearance rejects unsafe offsets and a direct through-target trajectory', () => {
  const flight = createRelativeFlight(stationary, actuation, tuning)
  const unsafe = flight.forecast(initial(), { ...rendezvous, targetLocalOffsetM: [0, 0, 2] }, budget, 2200)
  assert.equal(unsafe.outcome, 'unsafe-clearance')
  const crossing = flight.forecast(initial([-5, 0, 0], [100, 0, 0]), { ...rendezvous,
    kind: 'match-velocity' }, budget, 2200)
  assert.equal(crossing.feasible, false)
  assert.equal(crossing.outcome, 'unsafe-clearance')
  const stopped = crossing.trajectory.at(-1)!
  assert.equal(stopped.contact?.bodyId, 'target:77')
  assert.ok(stopped.state.flight.positionM[0] <= -4 + 1e-8)
  assert.equal(stopped.fundedQ, 0)
})
