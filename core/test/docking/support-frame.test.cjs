const assert = require('node:assert/strict')
const { test } = require('node:test')
const { currentStationPose, supportTransform } = require('../../dist/world/support-frame')
const { assertLifecycleFrame } = require('../../dist/characters/run-persistence')

const near = (actual, expected) => actual.forEach((value, i) =>
  assert.ok(Math.abs(value - expected[i]) < 1e-12, `${actual} differs from ${expected}`))
const station = { version: 1, kind: 'open-space', regionId: 'fixture-region', supportId: 'fixture-inertial',
  gravityModelId: 'fixture-gravity', position: [10, 20, 30], velocity: [10, 2, 1],
  angularVelocity: [0, 0, 2], orientation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] }
const avatar = { ...station, position: [10, 23, 30], velocity: [4, 3, 1], angularVelocity: [0, 0, 3] }

test('a rotating, translating station changes only the basis of position and motion', () => {
  const transform = supportTransform('station-local', 'station-a', station)
  const { frame, motion } = transform.toLocal(avatar)
  assert.equal(frame.kind, 'station-local')
  assert.equal(frame.supportId, 'station-a')
  assertLifecycleFrame(frame)
  near(frame.position, [3, 0, 0])
  near(motion.velocity, [1, 0, 0])
  near(motion.angularVelocity, [0, 0, 1])
  near(motion.orientation, [0, 0, 0, 1])
  const back = transform.toInertial(frame, motion)
  for (const key of ['position', 'velocity', 'angularVelocity', 'orientation']) near(back[key], avatar[key])
  assert.throws(() => transform.toInertial({ ...frame, supportId: 'station-b' }, motion), /another support/)
  assert.throws(() => transform.toInertial({ ...frame, kind: 'ship-local' }, motion), /another support/)
  for (const other of [{ supportId: 'other-inertial' }, { regionId: 'other' }, { gravityModelId: 'other' }]) {
    assert.throws(() => transform.toLocal({ ...avatar, ...other }), /reference frame changed/)
  }
  assert.throws(() => transform.toLocal({ ...avatar, velocity: [NaN, 0, 0] }), /Invalid lifecycle frame/)
})

test('a station pose is usable only for its own identity, region, tick and owner fence', () => {
  const tick = { tick: '21', fence: 2 }
  const support = { stationId: 'station-a', tick, available: true, pose: station }
  const context = { regionId: 'fixture-region', tick }
  assert.deepEqual(currentStationPose(support, 'station-a', context), station)
  for (const change of [{ stationId: 'station-b' }, { available: false }, { tick: { ...tick, tick: '20' } },
    { tick: { ...tick, fence: 1 } }, { pose: { ...station, regionId: 'other' } }]) {
    assert.throws(() => currentStationPose({ ...support, ...change }, 'station-a', context), /support unavailable/)
  }
  assert.throws(() => currentStationPose(null, 'station-a', context), /support unavailable/)
})
