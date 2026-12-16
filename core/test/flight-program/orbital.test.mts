import assert from 'node:assert/strict'
import test from 'node:test'
import { encode, ratio } from '../../../client/src/exact.ts'
import { createFlightKernel, type FlightState, type Source } from '../../../client/src/flightPhysics/kernel.ts'
import type { PowerLedger } from '../../../client/src/flightPhysics/powerLedger.ts'
import { freshModule, type ModuleDefinition } from '../../../client/src/moduleProgression.ts'
import { FlightProgramAuthority, ratings } from './authority.mts'
import { OrbitalQualification, publishedPlanet, planetReference } from './orbital.mts'
import { dt } from './rotation.mts'

const admission = { actor: 'scout-owner', approved: true, exteriorClosed: true, occupantsInside: true, structureIntact: true }
const power: PowerLedger = {
  version: 1, revision: 0, capacityQ: 500_000, freeQ: 480_000, safetyQ: 5000, safetyTargetQ: 5000, reservations: [],
}
const near = (actual: number, expected: number, tolerance = 1e-10) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`)
const flight = (mode: 'ascent' | 'capture'): FlightState => ({
  frameId: 'fixture-inertial', epochS: 0, massKg: 100,
  positionM: mode === 'ascent' ? [100.02, 0, 0] : [0, 180, 0],
  velocityMps: mode === 'ascent' ? [0, 0, 0] : [12, 0, 0],
})
const mu = 10_000

function energy(state: readonly number[]) {
  return (state[3]! ** 2 + state[4]! ** 2 + state[5]! ** 2) / 2 - mu / Math.hypot(state[0]!, state[1]!, state[2]!)
}

// Independent RK4 reference for this stationary spherical fixture. It does
// not call the trajectory kernel, the adapter, or the orbital admission math.
function referencePeriod(start: FlightState, duration: number) {
  let values = [...start.positionM, ...start.velocityMps]
  let minRadius = Math.hypot(...start.positionM)
  const baseEnergy = energy(values)
  let maximumDrift = 0
  const deriv = (s: number[]) => {
    const gravity = -mu / Math.hypot(s[0]!, s[1]!, s[2]!) ** 3
    return [s[3]!, s[4]!, s[5]!, s[0]! * gravity, s[1]! * gravity, s[2]! * gravity]
  }
  const stride = duration / Math.ceil(duration * 128)
  const combine = (s: number[], delta: number[], scale: number) => s.map((value, i) => value + delta[i]! * scale)
  for (let i = 0; i < Math.ceil(duration * 128); i++) {
    const a = deriv(values), b = deriv(combine(values, a, stride / 2))
    const c = deriv(combine(values, b, stride / 2)), d = deriv(combine(values, c, stride))
    values = values.map((value, j) => value + stride * (a[j]! + 2 * b[j]! + 2 * c[j]! + d[j]!) / 6)
    minRadius = Math.min(minRadius, Math.hypot(values[0]!, values[1]!, values[2]!))
    maximumDrift = Math.max(maximumDrift, Math.abs(energy(values) / baseEnergy - 1))
  }
  return { values, minRadius, maximumDrift }
}

for (const mode of ['ascent', 'capture'] as const) {
  test(`approved ${mode} reaches a measured bound orbit with exact receipts and no free motion`, t => {
    const trial = new OrbitalQualification(flight(mode), power)
    const initial = trial.snapshot()
    const forecast = trial.preflight(mode, { ...admission, approved: false })
    assert.equal(forecast.kind, 'admitted')
    assert.deepEqual(trial.snapshot(), initial)
    assert.deepEqual(trial.approve(mode, { ...admission, approved: false }), { kind: 'refused', reason: 'approval' })
    assert.deepEqual(trial.approve(mode, admission), forecast)
    const staged = trial.snapshot().power
    const actual = Array.from({ length: forecast.durationTicks }, (_, index) => {
      const receipt = trial.tick()!
      if (index + 1 < forecast.durationTicks) assert.equal(trial.snapshot().status, 'active')
      return receipt
    })
    assert.deepEqual(actual, forecast.trace)
    const final = trial.snapshot()
    assert.equal(final.status, 'verified')
    assert.equal(final.tick, mode === 'ascent' ? 1617 : 129)
    assert.equal(forecast.reserveQ, mode === 'ascent' ? 302_780 : 27_000)
    assert.equal(forecast.actuatorQ, mode === 'ascent' ? 174_220 : 27_000)
    assert.equal(actual.reduce((sum, receipt) => sum + receipt.releasedQ, 0), forecast.reserveQ - forecast.actuatorQ)
    const inputQ = actual.reduce((sum, receipt) => sum + receipt.linearQ + receipt.angularQ, 0)
    const generationQ = actual.reduce((sum, receipt) => sum + receipt.generatedQ, 0)
    assert.equal(generationQ, 0)
    assert.ok(actual.every(receipt => receipt.auxiliary.length === 0))
    const netQ = power.freeQ - final.power.freeQ
    assert.equal(netQ, inputQ - generationQ)
    assert.equal(inputQ, forecast.actuatorQ)
    const peakW = Math.max(...actual.map(receipt => receipt.linearQ + receipt.angularQ))
    assert.equal(peakW, mode === 'ascent' ? 6000 : 3000)
    assert.equal(staged.freeQ, power.freeQ - forecast.reserveQ)
    assert.equal(final.power.safetyQ, power.safetyQ)
    assert.deepEqual(final.power.reservations, [])
    assert.ok(actual.slice(-120).every(receipt => receipt.angularQ === 0 && receipt.linearQ === 0))
    assert.ok(forecast.minClearanceM >= (mode === 'ascent' ? 0.0199 : 79.9))
    if (mode === 'ascent') assert.ok(actual.some(receipt => receipt.angularQ > 0))
    else {
      assert.ok(actual.slice(0, 9).every(receipt => receipt.mode === 'reverse' && receipt.angularQ === 0))
      assert.deepEqual(final.rotation.heading, [1, 0, 0])
    }

    const start = final.flight
    const baseEnergy = energy([...start.positionM, ...start.velocityMps])
    assert.ok(baseEnergy < 0)
    const period = 2 * Math.PI * Math.sqrt((-mu / (2 * baseEnergy)) ** 3 / mu)
    const ref = referencePeriod(start, period)
    assert.ok(ref.minRadius > 120)
    assert.ok(ref.maximumDrift < 1e-9)
    near(ref.minRadius, forecast.orbit.periapsisM, 1e-4)

    const kernel = createFlightKernel(publishedPlanet, planetReference)
    const count = Math.ceil(period * 4), dt = period / count
    let state = start, minRadius = Infinity, drift = 0
    for (let i = 0; i < count; i++) {
      const step = kernel.step(state, dt)
      assert.equal(step.kind, 'advanced')
      assert.equal(step.usedJ, 0)
      state = step.state
      minRadius = Math.min(minRadius, Math.hypot(...state.positionM))
      drift = Math.max(drift, Math.abs(energy([...state.positionM, ...state.velocityMps]) / baseEnergy - 1))
    }
    const endError = Math.hypot(...state.positionM.map((position, index) => position - ref.values[index]!))
    assert.ok(endError < 0.1)
    assert.ok(drift < 1e-5)
    near(minRadius, ref.minRadius, 0.03)
    t.diagnostic(JSON.stringify({
      fixture: planetReference, mode, massKg: start.massKg, ticks: final.tick,
      inputQ, generationQ, netQ, peakW, reservedQ: forecast.reserveQ,
      freeAtAdmissionQ: staged.freeQ, freeAtEndQ: final.power.freeQ, protectedQ: final.power.safetyQ,
      minSampledPassageClearanceM: forecast.minClearanceM, referenceOrbitClearanceM: ref.minRadius - 100,
      orbitPositionErrorM: endError, relativeOrbitDrift: drift,
    }))
  })
}

test('preflight rejects unapproved, underpowered, obstructed, and infeasible plans without mutating state', t => {
  const ascent = new OrbitalQualification(flight('ascent'), power)
  const initial = ascent.snapshot()
  assert.deepEqual(ascent.approve('ascent', { ...admission, actor: 'observer' }), { kind: 'refused', reason: 'approval' })
  for (const flag of ['exteriorClosed', 'occupantsInside', 'structureIntact'] as const) {
    assert.deepEqual(ascent.approve('ascent', { ...admission, [flag]: false }), { kind: 'refused', reason: 'configuration' })
  }
  assert.deepEqual(ascent.snapshot(), initial)
  for (const [mode, reservedQ] of [['ascent', 302_780], ['capture', 27_000]] as const) {
    const lowPower = new OrbitalQualification(flight(mode), { ...power, freeQ: reservedQ - 1 })
    const before = lowPower.snapshot()
    assert.deepEqual(lowPower.approve(mode, admission), { kind: 'refused', reason: 'funding' })
    assert.deepEqual(lowPower.snapshot(), before)
    t.diagnostic(JSON.stringify({ mode, outcome: 'refused', requiredQ: reservedQ, freeQ: before.power.freeQ,
      inputQ: 0, netQ: 0, peakW: 0, protectedQ: before.power.safetyQ }))
  }
  const lowSafety = new OrbitalQualification(flight('ascent'), { ...power, safetyQ: 0 })
  assert.deepEqual(lowSafety.approve('ascent', admission), { kind: 'refused', reason: 'funding' })
  const heavy = new OrbitalQualification({ ...flight('ascent'), massKg: 10_000 }, power)
  assert.deepEqual(heavy.approve('ascent', admission), { kind: 'refused', reason: 'departure' })

  const obstruction = { ...publishedPlanet, revision: 2, bodies: [{
    ...publishedPlanet.bodies[0]!, terrain: [{
      id: 'ridge', roofM: [[100.1, -2, 5], [103, 0, 5], [100.1, 2, 5]] as const, baseZM: -2,
    }],
  }] }
  const blocked = new OrbitalQualification(flight('ascent'), power, obstruction, { ...planetReference, revision: 2 })
  const blockedState = blocked.snapshot()
  assert.deepEqual(blocked.approve('ascent', admission), { kind: 'refused', reason: 'clearance' })
  assert.deepEqual(blocked.snapshot(), blockedState)
  assert.throws(() => new OrbitalQualification(flight('ascent'), power, obstruction, planetReference), /source/)
  const farSide = { ...publishedPlanet, revision: 3, bodies: [{
    ...publishedPlanet.bodies[0]!, terrain: [{
      id: 'far-ridge', roofM: [[-195, -2, 2], [-190, 0, 2], [-195, 2, 2]] as const, baseZM: -2,
    }],
  }] }
  const unsafeOrbit = new OrbitalQualification(flight('ascent'), power, farSide, { ...planetReference, revision: 3 })
  assert.deepEqual(unsafeOrbit.preflight('ascent', admission), { kind: 'refused', reason: 'orbit' })
  const far = new OrbitalQualification({ ...flight('capture'), positionM: [0, 220, 0] }, power)
  assert.deepEqual(far.approve('capture', admission), { kind: 'refused', reason: 'approach' })
  const failed = new OrbitalQualification({ ...flight('capture'), velocityMps: [14, 0, 0] }, power)
  const failedState = failed.snapshot()
  assert.deepEqual(failed.approve('capture', admission), { kind: 'refused', reason: 'orbit' })
  assert.deepEqual(failed.snapshot(), failedState)
})

test('an uncommanded flyby and a refused capture both continue ordinary unpowered motion', () => {
  for (const speed of [12, 14]) {
    const start = { ...flight('capture'), velocityMps: [speed, 0, 0] as const }
    const uncommanded = new OrbitalQualification(start, power)
    if (speed === 14) assert.equal(uncommanded.approve('capture', admission).kind, 'refused')
    const kernel = createFlightKernel(publishedPlanet, planetReference)
    let trajectory = start as FlightState
    for (let i = 0; i < 240; i++) {
      const reference = kernel.step(trajectory, 1 / 60)
      assert.equal(reference.kind, 'advanced')
      const actual = uncommanded.tick()!
      assert.equal(actual.linearQ + actual.angularQ, 0)
      assert.deepEqual(actual.flight, reference.state)
      trajectory = reference.state
    }
    assert.equal(uncommanded.snapshot().status, 'idle')
    assert.ok(energy([...trajectory.positionM, ...trajectory.velocityMps]) > 0)
    assert.ok(Math.hypot(...trajectory.positionM) > 180)
    assert.equal(uncommanded.snapshot().power.freeQ, power.freeQ)
  }
})

test('cancel and loss of funding preserve physically accrued motion and only settle unspent charge', t => {
  const capture = new OrbitalQualification(flight('capture'), power)
  assert.equal(capture.approve('capture', admission).kind, 'admitted')
  assert.equal(capture.tick()!.linearQ, 3000)
  const before = capture.snapshot()
  assert.equal(capture.cancel(), true)
  const cancelled = capture.snapshot()
  assert.deepEqual(cancelled.flight, before.flight)
  assert.deepEqual(cancelled.rotation, before.rotation)
  assert.equal(cancelled.power.freeQ, power.freeQ - 3000)
  assert.equal(capture.tick()!.linearQ, 0)
  assert.equal(capture.snapshot().status, 'cancelled')

  const interruptedCapture = new OrbitalQualification(flight('capture'), power)
  assert.equal(interruptedCapture.approve('capture', admission).kind, 'admitted')
  assert.equal(interruptedCapture.tick()!.linearQ, 3000)
  const paidMotion = interruptedCapture.snapshot()
  const interruption = interruptedCapture.tick(false)!
  const passive = createFlightKernel(publishedPlanet, planetReference).step(paidMotion.flight, 1 / 60)
  assert.equal(passive.kind, 'advanced')
  assert.deepEqual(interruption.flight, passive.state)
  assert.equal(interruption.linearQ, 0)
  assert.equal(interruptedCapture.snapshot().status, 'interrupted')
  assert.ok(energy([...interruption.flight.positionM, ...interruption.flight.velocityMps]) > 0)
  assert.equal(interruptedCapture.tick()!.linearQ, 0)
  const stoppedCapture = interruptedCapture.snapshot()
  const captureReservedQ = stoppedCapture.power.reservations.reduce((sum, item) => sum + item.remainingQ, 0)
  const captureNetQ = power.freeQ - stoppedCapture.power.freeQ - captureReservedQ
  assert.equal(captureNetQ, 3000)
  assert.equal(stoppedCapture.power.safetyQ, power.safetyQ)
  t.diagnostic(JSON.stringify({ mode: 'capture', outcome: stoppedCapture.status, inputQ: 3000, netQ: captureNetQ,
    peakW: 3000, freeQ: stoppedCapture.power.freeQ, reservedQ: captureReservedQ, protectedQ: stoppedCapture.power.safetyQ }))

  const ascent = new OrbitalQualification(flight('ascent'), power)
  assert.equal(ascent.approve('ascent', admission).kind, 'admitted')
  const opening = ascent.snapshot()
  const stopped = ascent.tick(false)!
  assert.equal(stopped.status, 'interrupted')
  assert.equal(stopped.linearQ + stopped.angularQ, 0)
  assert.equal(ascent.snapshot().status, 'interrupted')
  assert.equal(ascent.snapshot().power.freeQ, opening.power.freeQ)
  assert.deepEqual(ascent.snapshot().power.reservations, opening.power.reservations)
  assert.notDeepEqual(stopped.flight.velocityMps, opening.flight.velocityMps) // gravity continues
  for (let i = 0; i < 30; i++) {
    const prior = ascent.snapshot()
    if (!ascent.tick()) {
      assert.deepEqual(ascent.snapshot().flight, prior.flight)
      assert.deepEqual(ascent.snapshot().power, prior.power)
      break
    }
  }
  assert.equal(ascent.snapshot().status, 'failed')
  assert.deepEqual(ascent.snapshot().safetyOutcome, { reason: 'contact', bodyId: 'fixture-globe' })
  const failed = ascent.snapshot()
  assert.equal(ascent.tick(), undefined)
  assert.deepEqual(ascent.snapshot(), failed)
  const ascentReservedQ = failed.power.reservations.reduce((sum, item) => sum + item.remainingQ, 0)
  assert.equal(failed.power.freeQ + ascentReservedQ, power.freeQ)
  t.diagnostic(JSON.stringify({ mode: 'ascent', outcome: failed.safetyOutcome, inputQ: 0, netQ: 0, peakW: 0,
    freeQ: failed.power.freeQ, reservedQ: ascentReservedQ, protectedQ: failed.power.safetyQ }))
})

test('Vesper reference gravity brackets a funded radial lift tick at Scout dry mass', t => {
  // Published inputs: docs/specifications/navigation/flight-physics-and-power.md
  // at fcdd599, Physical model (Vesper) and N4 approved integration (Scout dry mass).
  const radiusM = 2_985_359
  const surfaceGravityMps2 = 4.223197713467944
  const massKg = 100_000
  const bodyId = 'vesper-reference-sphere'
  // Local point-mass reduction for one tick; this does not publish a site or ephemeris.
  const source: Source = { id: 'vesper-radial-qualification', revision: 1, frameId: 'vesper-local-inertial',
    schemaVersion: 1, originEpochS: 0, validFromS: 0, validThroughS: dt,
    bodies: [{ id: bodyId, radiusM, muM3PerS2: surfaceGravityMps2 * radiusM ** 2,
      centerAtEpochM: [0, 0, 0], velocityMps: [0, 0, 0], terrain: [] }] }
  const reference = { id: source.id, revision: source.revision, frameId: source.frameId, bodyIds: [bodyId] }
  const kernel = createFlightKernel(source, reference)
  // Reuse the synthetic ascent's 2 cm gap to avoid starting in contact with the reference sphere.
  const start: FlightState = { frameId: reference.frameId, epochS: 0, massKg,
    positionM: [radiusM + 0.02, 0, 0], velocityMps: [0, 0, 0] }
  const localGravityMps2 = surfaceGravityMps2 * (radiusM / start.positionM[0]) ** 2
  const neutralW = massKg * localGravityMps2 // 1 N·s/J; radial thrust just balances weight.
  const belowW = Math.floor(neutralW)
  const aboveW = belowW + 1
  const clock = { kind: 'active', tick: '1' } as const
  const enqueue = (authority: FlightProgramAuthority, budgetQ: number) => authority.dispatch({
    actor: admission.actor, requestId: 'radial-burn', expectedRevision: 0,
    intent: { kind: 'enqueue', startTick: 1, budgetQ, program: { kind: 'burn', mode: 'ahead', percent: 100, ticks: 1 } },
  })
  const create = (watts: number, openingPower = power) => {
    // Use the existing rating multiplier to inject a derived test input,
    // not a Scout upgrade tier. Give the fixture actuator exactly one tick of wear budget.
    const definition: ModuleDefinition = { id: 'radial-test-thruster', kind: 'thruster',
      baseDurability: `${watts}/1`, wearPerUnit: '1/1', upgrades: { aheadPower: [{
        blueprint: 'fixture', multiplier: encode(ratio(BigInt(watts), BigInt(ratings.ahead))),
        ingredients: { mineral: 1 }, commissioningQ: 1,
      }] } }
    return new FlightProgramAuthority(admission.actor, kernel, { tick: 0, flight: start, power: openingPower,
      thruster: { ...freshModule(definition), levels: { aheadPower: 1 } } }, undefined, definition)
  }

  for (const watts of [belowW, aboveW]) {
    const trial = create(watts)
    assert.equal(enqueue(trial, watts).kind, 'accepted') // At 60 Hz, one integer watt is one quantum per tick.
    const staged = trial.snapshot()
    assert.equal(staged.power.freeQ, power.freeQ - watts)
    assert.deepEqual(staged.power.reservations, [{ consumerId: 'radial-burn', remainingQ: watts }])
    const forecast = trial.forecast(1)
    assert.deepEqual(trial.snapshot(), staged)
    assert.equal(forecast.spentQ, String(watts))
    const receipt = trial.advance(clock)
    assert.ok(receipt)
    assert.deepEqual(forecast.receipts, [receipt])
    assert.equal(receipt.status, 'completed')
    assert.equal(receipt.linearQ, watts)
    assert.equal(receipt.angularQ + receipt.generatedQ + receipt.releasedQ, 0)
    assert.deepEqual(receipt.auxiliary, [])
    // At roughly nanometre displacement near neutral, check velocity against the
    // initial force balance rather than requiring a sign from rounded position.
    const radialMps = receipt.flight.velocityMps[0]
    near(radialMps, (watts / massKg - localGravityMps2) * dt)
    assert.equal(Math.sign(radialMps), watts === aboveW ? 1 : -1)
    const end = trial.snapshot()
    assert.equal(power.freeQ - end.power.freeQ, watts)
    assert.equal(end.power.safetyQ, power.safetyQ)
    assert.deepEqual(end.power.reservations, [])
    t.diagnostic(JSON.stringify({ fixture: reference.id, inputRevision: 'fcdd599', massKg, neutralW,
      radialMps, inputQ: receipt.linearQ, netQ: power.freeQ - end.power.freeQ, protectedQ: end.power.safetyQ }))
  }

  const short = create(aboveW, { ...power, freeQ: aboveW - 1 })
  const opening = short.snapshot()
  assert.deepEqual(enqueue(short, aboveW), { kind: 'rejected', reason: 'budget' })
  assert.deepEqual(short.snapshot(), opening)
  // Enqueue can earmark the available charge, but execution must refuse the short grant.
  assert.equal(enqueue(short, aboveW - 1).kind, 'accepted')
  const staged = short.snapshot()
  const coast = short.advance(clock)
  assert.ok(coast)
  assert.equal(coast.status, 'interrupted')
  assert.equal(coast.linearQ + coast.angularQ + coast.generatedQ + coast.releasedQ, 0)
  assert.ok(coast.flight.positionM[0] < start.positionM[0])
  assert.ok(coast.flight.velocityMps[0] < 0)
  const passive = kernel.step(start, dt)
  assert.equal(passive.kind, 'advanced')
  assert.deepEqual(coast.flight, passive.state)
  const afterCoast = short.snapshot()
  assert.deepEqual(afterCoast.power, { ...staged.power, revision: staged.power.revision + 1 })
  assert.deepEqual(afterCoast.thruster, opening.thruster)
})
