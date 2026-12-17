import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { openVesperMotionSource } from './flightPhysics/vesperMotionSource.ts'

const world = readFileSync(new URL('../tests/assets/vesper/starting-world-v1.json', import.meta.url), 'utf8')
const motion = readFileSync(new URL('../tests/assets/vesper/starting-motion-v1.json', import.meta.url), 'utf8')
const reference = { day: 20454, nanos: 69_184_000_000, scale: 'tt' } as const
const near = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`)

test('reads the archived Vesper identity, authored arrival and reference-frame motion', async () => {
  const source = await openVesperMotionSource(world, motion)
  assert.equal(source.worldRevision, 'awakening-world-v1')
  assert.equal(source.worldDigest, 'e2bfc551786763078fbe8f48dff0cd71813da7786eb39a6906ba19541fd87bef')
  assert.equal(source.motionDigest, '60aa4ab68e422d640ee0dfed0f8698698e426a936ba314762694f6af6cd6a781')
  assert.deepEqual(source.referenceEpoch, reference)
  assert.deepEqual(source.axialSpinRadPerS, [0, 0, 0])
  assert.equal(source.surfacePressurePa, 0)
  assert.deepEqual(source.arrival, {
    bodyId: 'salimon-fiction:awakening.s000000.p00',
    shipTangentXZMetres: [0, 0], travelerTangentXZMetres: [14, 0],
    shipClearanceRadiusM: 12, authoredCapRadiusM: 80,
  })

  // The native reference puts Vesper on +X, moving toward +Z, with no Y motion.
  const zero = source.sample(reference)
  const [vesper, star] = zero.bodies
  assert.deepEqual(zero.originM, [64_650_767_993.100555, 0, 0])
  assert.equal(zero.originVelocityMps[0], 0)
  assert.equal(zero.originVelocityMps[1], 0)
  near(zero.originVelocityMps[2], 29_362.993644006194, 1e-8)
  near(zero.originAccelerationMps2[0], -0.01333604259472926, 1e-14)
  assert.deepEqual(vesper!.centerM, [0, 0, 0])
  assert.equal(vesper!.radiusM, 2_985_359)
  near(vesper!.muM3PerS2 / vesper!.radiusM ** 2, 4.223197713467944, 1e-14)
  assert.equal(star!.id, 'salimon-fiction:awakening.s000000.star')
  assert.equal(star!.radiusM, 347_553_315)
  assert.equal(star!.centerM[0], -zero.originM[0])
})

test('samples the analytic track before and after the TT reference', async () => {
  const source = await openVesperMotionSource(world, motion)
  const positive = source.sample({ ...reference, day: reference.day + 1 })
  const negative = source.sample({ ...reference, day: reference.day - 1 })
  // Reference evaluations of the archived authored circle at ±86,400 SI seconds.
  near(positive.originM[0], 64_600_997_867.90688, 0.0001)
  near(positive.originM[2], 2_536_311_607.1189394, 0.0001)
  near(negative.originM[0], positive.originM[0], 0.0001)
  near(negative.originM[2], -positive.originM[2], 0.0001)
  near(negative.originVelocityMps[0], -positive.originVelocityMps[0], 1e-8)
  near(negative.originVelocityMps[2], positive.originVelocityMps[2], 1e-8)
  near(positive.originVelocityMps[0], -1151.9383900745045, 1e-8)
  near(positive.originVelocityMps[2], 29340.389119495685, 1e-8)
  assert.equal(positive.originM[1], 0)
  assert.equal(positive.bodies[1]!.centerM[2], -positive.originM[2])
})

test('rejects changed publication bytes and invalid or mixed time scales', async () => {
  await assert.rejects(openVesperMotionSource(world.replace('2985359.0', '6200000.0'), motion), /Unverified/)
  await assert.rejects(openVesperMotionSource(world, motion.replace('69184000000', '0')), /Unverified/)
  await assert.rejects(openVesperMotionSource(world, ''), /Unverified/)
  const source = await openVesperMotionSource(world, motion)
  for (const epoch of [
    { ...reference, day: 3_000_001 }, { ...reference, day: Infinity },
    { ...reference, nanos: -1 }, { ...reference, nanos: 86_400_000_000_000 },
    { ...reference, nanos: 1.5 }, { ...reference, scale: 'utc' as never },
  ]) assert.throws(() => source.sample(epoch), /Invalid Vesper TT epoch/)
})
