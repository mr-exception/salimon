import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { length, scale, type Vec3 } from './flightPhysics/geometry.ts'
import { FlightSourceEpochError } from './flightPhysics/kernel.ts'
import { openVesperFlightKernel, VesperSweepUncertainError } from './flightPhysics/vesperFlightKernel.ts'

const world = readFileSync(new URL('../../core/src/world/publications/starting-world-v1.json', import.meta.url), 'utf8')
const motion = readFileSync(new URL('../../core/src/world/publications/starting-motion-v1.json', import.meta.url), 'utf8')
const radius = 2_985_359

test('canonical point sweep finds cap, transition and ridge entry before the nominal sphere', async () => {
  const kernel = await openVesperFlightKernel(world, motion)
  // Radial heights independently evaluated by the archived Rust leaf.
  const samples: [Vec3, number][] = [
    [[0, radius, 0], 0],
    [[330, radius, 0], 799.2843695801422],
    [[700, radius, -500], 1_597.9899288855784],
  ]
  for (const [direction, height] of samples) {
    const at = (offset: number) => scale(direction, (radius + height + offset) / length(direction))
    const hit = kernel.firstContact(at(3), at(-1), -0.5, 0.5)!
    assert.equal(hit.bodyId, 'salimon-fiction:awakening.s000000.p00')
    assert.equal(hit.terrainId, 'vesper-v1-radial')
    assert.ok(hit.fraction <= 0.75 && 0.75 - hit.fraction < 0.002, String(hit.fraction))
    assert.equal(kernel.firstContact(at(3), at(2), 86_400, 86_401), null)
  }
})

test('segment gravity uses TT and transport acceleration, and powered contact follows the curve', async () => {
  const kernel = await openVesperFlightKernel(world, motion)
  assert.deepEqual(kernel.referenceEpoch, { day: 20454, nanos: 69_184_000_000, scale: 'tt' })
  const positionM: Vec3 = [0, radius + 2, 0]
  const initial = { frameId: kernel.frameId, epochS: -0.5, positionM, velocityMps: [0, -10, 0] as Vec3, massKg: 1 }
  const gravity = kernel.gravity(positionM, 0)
  const starDistance = Math.hypot(64_650_767_993.100555, positionM[1])
  const starX = -64_650_767_993.100555 / starDistance * (6.67430e-11 * 8.351574e29 / starDistance ** 2)
  assert.ok(Math.abs(gravity[0] - (starX + 0.01333604259472926)) < 1e-14)
  assert.notDeepEqual(kernel.gravity(positionM, 86_400), gravity)

  const powerW = 20 - kernel.gravity(positionM, initial.epochS)[1]
  const hit = kernel.step(initial, 1, { direction: [0, 1, 0], powerW, fundedJ: powerW })
  assert.equal(hit.kind, 'contact')
  if (hit.kind !== 'contact') return
  // The Y coordinate is r + 2 - 10t + 10t²: both ends are clear.
  const expected = (10 - Math.sqrt(20)) / 20
  assert.ok(Math.abs(hit.contact!.fraction - expected) < 0.002)
  assert.equal(hit.usedJ, powerW * hit.contact!.fraction)
  assert.equal(hit.usedJ + hit.unusedJ, powerW)
  assert.equal(hit.state.epochS, -0.5 + hit.contact!.fraction)
  assert.equal(kernel.firstContact(positionM, positionM, -0.5, 0.5), null)
  assert.throws(() => kernel.step({ ...initial, frameId: 'wrong' }, 1), /frame/)
})

test('invalid epochs and unverified precision or search exhaustion fail closed', async () => {
  const kernel = await openVesperFlightKernel(world, motion)
  const point: Vec3 = [0, radius + 2, 0]
  assert.throws(() => kernel.firstContact(point, point, 0, Infinity), /TT offset/)
  assert.throws(() => kernel.firstContact(point, point, 1, 0), /reverses/)
  assert.throws(() => kernel.firstContact(point, [1e15, 0, 0], 0, 1), VesperSweepUncertainError)
  assert.throws(() => kernel.firstContact([-70, radius + 0.005, 0], [70, radius + 0.005, 0], 0, 1),
    /interval budget/)
})

test('Vesper contact rejects zero advance or excessive spatial backoff at a distant epoch', async () => {
  const kernel = await openVesperFlightKernel(world, motion)
  const initial = {
    frameId: kernel.frameId, epochS: 2e11, positionM: [0, radius + 0.01, 0] as Vec3,
    velocityMps: [0, -1_000, 0] as Vec3, massKg: 1,
  }
  const thrust = { direction: [0, -1, 0] as Vec3, powerW: 100, fundedJ: 100 }
  // The first case cannot advance. In the next two, one epoch ULP spans about 30 mm.
  for (const height of [0.01, 0.04, 0.06]) {
    const state = { ...initial, positionM: [0, radius + height, 0] as Vec3 }
    assert.throws(() => kernel.step(state, 1, thrust), FlightSourceEpochError)
    assert.deepEqual(state.positionM, [0, radius + height, 0])
    assert.equal(state.epochS, initial.epochS)
    assert.equal(thrust.fundedJ, 100)
  }

  const hit = kernel.step({ ...initial, positionM: [0, radius + 0.1, 0], velocityMps: [0, -8, 0] }, 1, thrust)
  assert.equal(hit.kind, 'contact')
  if (hit.kind !== 'contact') return
  const elapsed = hit.state.epochS - initial.epochS
  assert.ok(elapsed > 0)
  assert.equal(hit.contact!.fraction, elapsed)
  assert.equal(hit.usedJ, thrust.powerW * elapsed)
  assert.equal(hit.unusedJ + hit.usedJ, thrust.fundedJ)
  assert.equal(hit.impulseNs[1], -hit.usedJ)
})

test('ordinary 60 Hz contacts share one represented duration across position, fraction and spend', async () => {
  const kernel = await openVesperFlightKernel(world, motion)
  const seconds = 1 / 60
  const powerW = 100
  const fundedJ = powerW * seconds
  for (const epochS of [-86_400, -60, -0.007, 60, 86_400]) {
    for (let heightMm = 2; heightMm <= 15; heightMm++) {
      const y = radius + heightMm / 1_000
      const positionM = [0, y, 0] as const
      const state = { frameId: kernel.frameId, epochS, positionM, velocityMps: [0, -1, 0] as const, massKg: 100 }
      const hit = kernel.step(state, seconds, { direction: [0, -1, 0], powerW, fundedJ })
      assert.equal(hit.kind, 'contact', `${epochS}s, ${heightMm}mm`)
      if (hit.kind !== 'contact') continue
      const elapsed = hit.state.epochS - epochS
      assert.ok(elapsed > 0 && elapsed < seconds)
      assert.equal(hit.contact!.fraction, elapsed / seconds)
      assert.equal(hit.usedJ, powerW * elapsed)
      assert.equal(hit.unusedJ, fundedJ - hit.usedJ)
      const accelerationY = kernel.gravity(positionM, epochS)[1] - powerW / state.massKg
      const displacementY = -elapsed + 0.5 * accelerationY * elapsed ** 2
      assert.ok(Math.abs(hit.state.positionM[1] - (y + displacementY)) < 1e-9)
      assert.ok(hit.state.positionM[1] >= radius && hit.state.positionM[1] < radius + 0.004)
    }
  }
})

test('split flight rejects an oversized TT cutoff adjustment or a collapsed boundary', async () => {
  const kernel = await openVesperFlightKernel(world, motion)
  const state = { frameId: kernel.frameId, epochS: 2e11, positionM: [0, radius + 0.0783, 0] as const,
    velocityMps: [0, -1_000, 0] as const, massKg: 100 }
  const thrust = { direction: [0, -1, 0] as const, powerW: 100, fundedJ: 0.0045 }
  assert.throws(() => kernel.step(state, 1, thrust), /segment exceeds the spatial backoff budget/)
  assert.throws(() => kernel.step(state, 1, { ...thrust, fundedJ: 0.001 }), /epoch resolution/)
  const clear = { ...state, positionM: [0, radius + 10, 0] as const, velocityMps: [0, 0, 0] as const }
  // Both nominal boundaries floor to the same epoch, leaving no represented coast.
  assert.throws(() => kernel.step(clear, 0.00005, thrust), /segment below epoch resolution/)
  assert.throws(() => kernel.step(clear, 0.00001), /step below epoch resolution/)
  const slow = kernel.step(clear, 1, thrust)
  assert.equal(slow.kind, 'advanced')
  if (slow.kind === 'advanced') {
    assert.equal(slow.state.epochS, clear.epochS + 1)
    assert.equal(slow.usedJ, thrust.powerW * 0.000030517578125)
    assert.equal(slow.unusedJ, thrust.fundedJ - slow.usedJ)
    assert.ok(slow.unusedJ > 0)
  }
})

test('ordinary split flight uses the represented powered cutoff and coast duration', async () => {
  const kernel = await openVesperFlightKernel(world, motion)
  const seconds = 1 / 60
  const thrust = { direction: [0, -1, 0] as const, powerW: 100, fundedJ: 0.45 }
  const requestedCutoffS = thrust.fundedJ / thrust.powerW
  for (const epochS of [-86_400, -60, 60, 86_400]) {
    for (const [clearanceM, outcome] of [[0.01, 'contact'], [1, 'advanced']] as const) {
      const initial = { frameId: kernel.frameId, epochS, positionM: [0, radius + clearanceM, 0] as const,
        velocityMps: [0, -1, 0] as const, massKg: 100 }
      const powered = kernel.step(initial, requestedCutoffS, thrust)
      assert.equal(powered.kind, 'advanced')
      if (powered.kind !== 'advanced') continue
      const result = kernel.step(initial, seconds, thrust)
      assert.equal(result.kind, outcome)
      const actualPoweredS = powered.state.epochS - epochS
      const actualCoastS = result.state.epochS - powered.state.epochS
      const totalS = result.state.epochS - epochS
      assert.ok(actualPoweredS > 0 && actualPoweredS <= requestedCutoffS && actualCoastS > 0 && totalS <= seconds)
      assert.equal(result.usedJ, thrust.powerW * actualPoweredS)
      assert.equal(result.unusedJ, thrust.fundedJ - result.usedJ)
      assert.equal(result.impulseNs[1], -result.usedJ)
      if (result.contact) assert.equal(result.contact.fraction, totalS / seconds)
      const coastDisplacementY = powered.state.velocityMps[1] * actualCoastS +
        0.5 * kernel.gravity(powered.state.positionM, powered.state.epochS)[1] * actualCoastS ** 2
      assert.ok(Math.abs(result.state.positionM[1] - (powered.state.positionM[1] + coastDisplacementY)) < 1e-9)
    }
  }
})
