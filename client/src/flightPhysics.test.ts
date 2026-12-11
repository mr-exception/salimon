import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Vec3 } from './flightPhysics/geometry.ts'
import { createFlightKernel, lightSpeedMps, type FlightState } from './flightPhysics/kernel.ts'
import { contactFixture, contactReference, orbitFixture, orbitReference,
  vacuumFixture, vacuumReference } from './flightPhysics/fixtures.ts'

const initial: FlightState = {
  frameId: 'local-inertial', epochS: 0, massKg: 100, positionM: [0, 0, 0], velocityMps: [0, 0, 0],
}
const near = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${actual} within ${tolerance} of ${expected}`)
const gap = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)

test('inertial coast, partial paid Ahead/Reverse and changed canonical mass', () => {
  const kernel = createFlightKernel(vacuumFixture, vacuumReference)
  const start: FlightState = { ...initial, velocityMps: [10, 0, 0] }
  const dry = kernel.step(start, 1, { direction: [1, 0, 0], powerW: 400, fundedJ: 0 })
  assert.deepEqual(dry, kernel.step(start, 1))
  assert.equal(dry.kind, 'advanced')
  assert.deepEqual(dry.state.positionM, [10, 0, 0])
  assert.deepEqual(dry.state.velocityMps, start.velocityMps)

  const receipt = { direction: [2, 0, 0] as Vec3, powerW: 400, fundedJ: 100 }
  const ahead = kernel.step(start, 1, receipt)
  assert.equal(ahead.kind, 'advanced')
  near(ahead.state.positionM[0], 10.875, 1e-13)
  assert.deepEqual(ahead.state.velocityMps, [11, 0, 0])
  assert.deepEqual(ahead.impulseNs, [100, 0, 0])
  assert.equal(ahead.usedJ, 100)
  assert.equal(ahead.unusedJ, 0)
  const heavier = kernel.step({ ...ahead.state, massKg: 200 }, 1, { ...receipt, direction: [-1, 0, 0] })
  assert.equal(heavier.kind, 'advanced')
  assert.deepEqual(heavier.impulseNs, [-100, 0, 0])
  near(heavier.state.velocityMps[0], 10.5, 1e-13)
  assert.equal(heavier.usedJ, 100)
  assert.throws(() => kernel.step(start, 1, { ...receipt, fundedJ: 401 }), /funding/)
  assert.deepEqual(start.velocityMps, [10, 0, 0])
})

// Independent reference: classic RK4 evaluating the point-mass ODE directly.
function refinedOrbit(start: FlightState, seconds: number) {
  const h = 1 / 64
  const derivative = ([x, y, z, vx, vy, vz]: number[]) => {
    const f = -900 / Math.pow(x! * x! + y! * y! + z! * z!, 1.5)
    return [vx!, vy!, vz!, f * x!, f * y!, f * z!]
  }
  const offset = (state: number[], change: number[], dt: number) => state.map((x, i) => x + dt * change[i]!)
  let phase = [...start.positionM, ...start.velocityMps]
  for (let i = 0; i < seconds / h; i++) {
    const a = derivative(phase)
    const b = derivative(offset(phase, a, h / 2))
    const c = derivative(offset(phase, b, h / 2))
    const d = derivative(offset(phase, c, h))
    phase = phase.map((x, j) => x + h / 6 * (a[j]! + 2 * b[j]! + 2 * c[j]! + d[j]!))
  }
  return phase
}

test('orbit converges toward analytic circle and independent refined eccentric orbit', t => {
  const kernel = createFlightKernel(orbitFixture, orbitReference)
  const circular: FlightState = { ...initial, positionM: [100, 0, 0], velocityMps: [0, 3, 0] }
  const eccentric: FlightState = { ...circular, velocityMps: [0, 2.5, 0] }
  const seconds = 200
  const angle = 0.03 * seconds
  const analytic = [100 * Math.cos(angle), 100 * Math.sin(angle), 0]
  const refined = refinedOrbit(eccentric, seconds)
  function propagate(state: FlightState, h: number) {
    for (let i = 0; i < seconds / h; i++) {
      const result = kernel.step(state, h)
      assert.equal(result.kind, 'advanced')
      assert.equal(result.usedJ, 0)
      state = result.state
    }
    return state
  }
  for (const [label, start, reference] of [['circular', circular, analytic], ['eccentric', eccentric, refined]] as const) {
    const runs = [1, 0.5, 0.25].map(h => propagate(start, h))
    const errors = runs.map(run => gap(run.positionM, reference))
    assert.ok(errors[1]! < errors[0]! / 3.8 && errors[2]! < errors[1]! / 3.8)
    assert.ok(errors[2]! < (label === 'circular' ? 0.014 : 0.020))
    const energy = (state: FlightState) => Math.hypot(...state.velocityMps) ** 2 / 2 - 900 / Math.hypot(...state.positionM)
    const relativeDrift = Math.abs((energy(runs[2]!) - energy(start)) / energy(start))
    assert.ok(relativeDrift < 0.0001)
    if (label === 'eccentric') assert.ok(gap(runs[2]!.velocityMps, reference.slice(3)) < 0.007)
    assert.deepEqual(runs[2], propagate(start, 0.25))
    t.diagnostic(`${label} position errors (m): ${errors.join(', ')}; fine relative energy drift: ${relativeDrift}`)
  }
})

test('swept body and sloping terrain detect first contact within a step', t => {
  const kernel = createFlightKernel(contactFixture, contactReference)
  const sphere = kernel.firstContact([-10, 0, 0], [40, 0, 0], 0, 1)
  assert.equal(sphere?.bodyId, 'moving')
  assert.equal(sphere.terrainId, null)
  const sphereErrorS = Math.abs(sphere.fraction - 8 / 46)
  near(sphereErrorS, 0, 1e-14)
  const tangent = kernel.firstContact([-10, 2, 0], [40, 2, 0], 0, 1)
  near(tangent!.fraction, 10 / 46, 1e-14)
  assert.equal(kernel.firstContact([-10, 2.0001, 0], [10, 2.0001, 0], 0, 1), null)
  const ramp = kernel.firstContact([0, 0, 9], [4, 0, -1], 0, 1)
  assert.equal(ramp?.terrainId, 'ramp')
  const terrainErrorS = Math.abs(ramp.fraction - 0.5)
  near(terrainErrorS, 0, 1e-14)
  t.diagnostic(`analytic moving sphere/terrain contact time errors (s): ${sphereErrorS}, ${terrainErrorS}`)

  const start: FlightState = { ...initial, positionM: [0, 0, 9], velocityMps: [4, 0, -10] }
  const whole = kernel.step(start, 1)
  assert.equal(whole.kind, 'contact')
  assert.equal(whole.contact?.terrainId, 'ramp')
  near(whole.state.epochS, 0.5, 1e-14)
  const before = kernel.step(start, 0.25)
  assert.equal(before.kind, 'advanced')
  const after = kernel.step(before.state, 0.75)
  assert.equal(after.kind, 'contact')
  near(after.state.epochS, whole.state.epochS, 1e-14)

  const driven = kernel.step(start, 1, { direction: [0, 0, -1], powerW: 100, fundedJ: 100 })
  assert.equal(driven.kind, 'contact')
  near(driven.state.epochS, 10 / (10 + Math.sqrt(110)), 1e-14)
  near(driven.usedJ, 100 * driven.state.epochS, 1e-12)
  near(driven.impulseNs[2], -driven.usedJ, 1e-12)
  near(driven.state.velocityMps[2], -10 - driven.usedJ / initial.massKg, 1e-14)
  near(driven.usedJ + driven.unusedJ, 100, 1e-12)
  // An intersection after the funded interval retains the full paid
  // impulse and reports contact time relative to the original step.
  const coastingHit = kernel.step({ ...initial, positionM: [-10, 0, 0], velocityMps: [20, 0, 0] }, 1,
    { direction: [1, 0, 0], powerW: 100, fundedJ: 10 })
  assert.equal(coastingHit.kind, 'contact')
  near(coastingHit.state.epochS, 0.1 + 6.395 / 16.1, 1e-14)
  near(coastingHit.contact!.fraction, coastingHit.state.epochS, 1e-14)
  assert.equal(coastingHit.usedJ, 10)
  assert.equal(coastingHit.unusedJ, 0)
  near(coastingHit.state.velocityMps[0], 20.1, 1e-14)

  const alreadyTouching = kernel.step({ ...start, positionM: [0, 0, 4] }, 0.5,
    { direction: [0, 0, -1], powerW: 100, fundedJ: 50 })
  assert.equal(alreadyTouching.kind, 'contact')
  assert.equal(alreadyTouching.usedJ, 0)
})

test('powered hits from rest and across a funding cutoff use the same position and paid time', () => {
  const kernel = createFlightKernel(contactFixture, contactReference)
  // With x following the ramp horizontally, its roof is at z=4. From one
  // metre above it with downward acceleration 100 m/s², t=√(2/100).
  const start: FlightState = { ...initial, massKg: 1, positionM: [0, 0, 5], velocityMps: [4, 0, 0] }
  const thrust = { direction: [0, 0, -1] as Vec3, powerW: 100, fundedJ: 100 }
  const hit = kernel.step(start, 1, thrust)
  assert.equal(hit.kind, 'contact')
  assert.equal(hit.contact?.terrainId, 'ramp')
  const time = Math.sqrt(2 / 100)
  near(hit.state.epochS, time, 1e-14)
  near(hit.state.positionM[2], 4, 1e-12)
  near(hit.state.velocityMps[2], -100 * time, 1e-12)
  near(hit.impulseNs[2], -100 * time, 1e-12)
  near(hit.usedJ, 100 * time, 1e-12)
  near(hit.unusedJ, 100 * (1 - time), 1e-12)

  const cutoff = kernel.step(start, 1, { ...thrust, fundedJ: 10 })
  assert.equal(cutoff.kind, 'contact')
  assert.equal(cutoff.contact?.terrainId, 'ramp')
  // A 0.1 s burn covers 0.5 m and leaves 10 m/s for the remaining 0.5 m.
  near(cutoff.state.epochS, 0.15, 1e-14)
  near(cutoff.state.positionM[2], 4, 1e-12)
  near(cutoff.state.velocityMps[2], -10, 1e-12)
  near(cutoff.impulseNs[2], -10, 1e-12)
  assert.equal(cutoff.usedJ, 10)
  assert.equal(cutoff.unusedJ, 0)

  // The translating sphere is entered and exited even though both endpoints
  // are outside it. Relative x is -10 + 50t² and entry occurs at x=-2.
  const sphere = kernel.step({ ...start, positionM: [-10, 0, 0] }, 1,
    { ...thrust, direction: [1, 0, 0] })
  assert.equal(sphere.kind, 'contact')
  assert.equal(sphere.contact?.bodyId, 'moving')
  near(sphere.state.epochS, 0.4, 1e-14)
  near(sphere.state.positionM[0], -0.4, 1e-12)
  near(sphere.usedJ, 40, 1e-12)
  near(sphere.unusedJ, 60, 1e-12)

  // Relative x=-3+4t-4t² touches the sphere only at the reversal.
  const reversal = { ...start, positionM: [-3, 0, 0] as Vec3, velocityMps: [8, 0, 0] as Vec3 }
  const reverse = { direction: [-1, 0, 0] as Vec3, powerW: 8, fundedJ: 8 }
  const tangent = kernel.step(reversal, 1, reverse)
  assert.equal(tangent.kind, 'contact')
  near(tangent.state.epochS, 0.5, 1e-14)
  assert.equal(kernel.step({ ...reversal, positionM: [-3.0001, 0, 0] }, 1, reverse).kind, 'advanced')
})

test('large sweeps keep initial gaps and fast near misses distinct from first contact', () => {
  const kernel = createFlightKernel({ ...contactFixture, bodies: [contactFixture.bodies[0]!] },
    { ...contactReference, bodyIds: ['moving'] })
  const speed = 2.5e8
  const thrust = { direction: [1, 0, 0] as Vec3, powerW: 100, fundedJ: 100 }
  const start: FlightState = { ...initial, positionM: [-10, 0, 0], velocityMps: [speed, 0, 0] }
  const receding = kernel.step({ ...start, velocityMps: [-speed, 0, 0] }, 1,
    { ...thrust, direction: [-1, 0, 0] })
  assert.equal(receding.kind, 'advanced')
  assert.equal(kernel.step({ ...start, positionM: [-10, 2.0001, 0] }, 1, thrust).kind, 'advanced')

  const approaching = kernel.step(start, 1, thrust)
  assert.equal(approaching.kind, 'contact')
  assert.equal(approaching.contact?.bodyId, 'moving')
  assert.ok(approaching.state.epochS > 0)
  near(approaching.state.epochS, 8 / (speed - 4), 1e-20)
  near(approaching.state.positionM[0] - 4 * approaching.state.epochS, -2, 1e-12)

  const overlap = kernel.step({ ...start, positionM: [-1, 0, 0] }, 1, thrust)
  assert.equal(overlap.kind, 'contact')
  assert.equal(overlap.state.epochS, 0)
  assert.equal(overlap.usedJ, 0)

  // The ship follows the ramp's horizontal motion. Its initial gap
  // is real even though it is tiny relative to the vertical sweep.
  const ramp: FlightState = { ...start, positionM: [0, 0, 4.0000001], velocityMps: [4, 0, speed] }
  const up = { ...thrust, direction: [0, 0, 1] as Vec3 }
  assert.equal(kernel.step(ramp, 1, up).kind, 'advanced')
  const roofHit = kernel.step({ ...ramp, velocityMps: [4, 0, -speed] }, 1,
    { ...up, direction: [0, 0, -1] })
  assert.equal(roofHit.kind, 'contact')
  assert.equal(roofHit.contact?.terrainId, 'ramp')
  assert.ok(roofHit.state.epochS > 0)
  near(roofHit.state.epochS, (ramp.positionM[2] - 4) / speed, 1e-22)
  near(roofHit.state.positionM[2], 4, 1e-14)
})

test('missing sources, malformed terrain, frame and epoch mismatch fail closed', () => {
  assert.throws(() => createFlightKernel({ ...contactFixture, bodies: [] }, contactReference), /source/)
  assert.throws(() => createFlightKernel({ ...contactFixture, revision: 2 }, contactReference), /source/)
  assert.throws(() => createFlightKernel({ ...orbitFixture, bodies: [{ ...orbitFixture.bodies[0]!, muM3PerS2: NaN }] }, orbitReference), /body/)
  const [body] = orbitFixture.bodies
  assert.throws(() => createFlightKernel({ ...orbitFixture, bodies: [{ ...body!, terrain: [
    { id: 'degenerate', roofM: [[0, 0, 4], [1, 0, 4], [2, 0, 4]], baseZM: 0 },
  ] }] }, orbitReference), /terrain/)
  const kernel = createFlightKernel(orbitFixture, orbitReference)
  assert.throws(() => kernel.step({ ...initial, frameId: 'render' }, 1), /frame/)
  assert.throws(() => kernel.step({ ...initial, epochS: 499.5 }, 1), /epoch/)
  assert.throws(() => kernel.step({ ...initial, massKg: 0 }, 1), /flight state/)
  assert.throws(() => kernel.gravity([0, 0, 0], 0), /body center/)
})

test('gravity selects strongest contributors deterministically and checks every body for contact', () => {
  const last = orbitFixture.bodies[0]!
  const bodies = [
    { ...last, id: 'a', centerAtEpochM: [-10, 0, 0] as Vec3, muM3PerS2: 100 },
    { ...last, id: 'b', centerAtEpochM: [0, 10, 0] as Vec3, muM3PerS2: 100 },
    { ...last, id: 'c', centerAtEpochM: [10, 0, 0] as Vec3, muM3PerS2: 50 },
  ]
  const ref = { ...orbitReference, bodyIds: ['a', 'b', 'c'] }
  const ordered = createFlightKernel({ ...orbitFixture, bodies }, ref, 1)
  const reversed = createFlightKernel({ ...orbitFixture, bodies: [...bodies].reverse() }, ref, 1)
  assert.deepEqual(ordered.gravity([0, 0, 0], 0), [-1, 0, 0])
  assert.deepEqual(ordered.gravity([0, 0, 0], 0), reversed.gravity([0, 0, 0], 0))
  assert.equal(ordered.firstContact([0, 0, 0], [15, 0, 0], 0, 1)?.bodyId, 'c')
})

test('sublight steps reject atomically without clamping velocity or consuming funding', () => {
  const kernel = createFlightKernel(vacuumFixture, vacuumReference)
  const start: FlightState = { ...initial, velocityMps: [lightSpeedMps - 1, 0, 0] }
  assert.equal(kernel.step(start, 1).kind, 'advanced')
  assert.deepEqual(kernel.step(start, 1, { direction: [1, 0, 0], powerW: 200, fundedJ: 200 }),
    { kind: 'rejected', reason: 'sublight-boundary' })
  assert.deepEqual(start, { ...initial, velocityMps: [lightSpeedMps - 1, 0, 0] })
  assert.deepEqual(kernel.step({ ...initial, velocityMps: [lightSpeedMps, 0, 0] }, 1),
    { kind: 'rejected', reason: 'sublight-boundary' })
})

test('radial fall contact converges toward the analytic arrival time', t => {
  const kernel = createFlightKernel(orbitFixture, orbitReference)
  const startRadius = 10, contactRadius = 5
  const ratio = contactRadius / startRadius
  const arrival = Math.sqrt(startRadius ** 3 / (2 * 900)) *
    (Math.acos(Math.sqrt(ratio)) + Math.sqrt(ratio * (1 - ratio)))
  function fall(stepSeconds: number) {
    let state: FlightState = { ...initial, positionM: [startRadius, 0, 0] }
    for (let step = 0; step < 2 / stepSeconds; step++) {
      const result = kernel.step(state, stepSeconds)
      assert.ok(result.kind !== 'rejected')
      if (result.kind === 'contact') {
        near(result.state.positionM[0], contactRadius, 1e-12)
        return result.state.epochS
      }
      state = result.state
    }
    assert.fail('Missed radial contact')
  }
  const errors = [1 / 8, 1 / 16, 1 / 32, 1 / 64].map(h => Math.abs(fall(h) - arrival))
  assert.ok(errors[1]! < errors[0]! && errors[2]! < errors[1]! && errors[3]! < errors[2]!)
  assert.ok(errors[3]! < 0.00005)
  t.diagnostic(`analytic radial contact time errors (s): ${errors.join(', ')}`)
})
