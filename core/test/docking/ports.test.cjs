const assert = require('node:assert/strict')
const { test } = require('node:test')
const { measureDockContact } = require('../../dist/docking/contact')

const approach = {
  regionId: 'fixture-region', frameId: 'fixture-local-inertial', tick: { fence: 2, tick: '21' },
  bodyId: 'ship-a', portId: 'forward', bodyKind: 'ship', operational: true, occupied: false, interfaceId: 'fixture-port',
  positionM: [100, 20, 0], pointVelocityMps: [10, 2, 1], angularVelocityRadS: [0, 0, 0.005],
  outward: [1, 0, 0], up: [0, 1, 0],
}
const target = { ...approach, bodyId: 'station-b', portId: 'ring', bodyKind: 'station',
  positionM: [100.02, 20, 0], outward: [-1, 0, 0] }
const limits = { separationM: 0.05, relativeSpeedMps: 0.01, relativeRotationRadS: 0.001,
  axisErrorRad: 0.01, rollErrorRad: 0.01 }

test('moving and rotating ports qualify by relative point motion and opposed axes', () => {
  const result = measureDockContact(approach, target, limits)
  assert.equal(result.eligible, true)
  assert.equal(result.measurements.relativeSpeedMps, 0)
  assert.equal(result.measurements.relativeRotationRadS, 0)
  assert.equal(result.measurements.axisErrorRad, 0)
  assert.ok(Math.abs(result.measurements.separationM - 0.02) < 1e-13)
  for (const mismatch of [
    { positionM: [100.06, 20, 0] }, { pointVelocityMps: [10, 2.02, 1] },
    { angularVelocityRadS: [0, 0, 0.007] }, { outward: [1, 0, 0] }, { up: [0, -1, 0] },
  ]) {
    const refused = measureDockContact(approach, { ...target, ...mismatch }, limits)
    assert.equal(refused.eligible, false)
    assert.equal(refused.reason, 'contact-envelope')
  }
})

test('rejects obsolete samples, occupied/incompatible ports, wrecks and invalid geometry or limits', () => {
  for (const mismatch of [
    { tick: { ...target.tick, tick: '20' } }, { tick: { ...target.tick, fence: 1 } },
    { regionId: 'other-region' }, { frameId: 'other-frame' },
  ]) assert.equal(measureDockContact(approach, { ...target, ...mismatch }, limits).reason, 'observation-changed')
  for (const mismatch of [
    { operational: false }, { occupied: true }, { bodyKind: 'wreck' }, { interfaceId: 'other-port' }, { bodyId: 'ship-a' },
  ]) assert.equal(measureDockContact(approach, { ...target, ...mismatch }, limits).reason, 'port-unavailable')
  assert.throws(() => measureDockContact(approach, { ...target, up: [1, 0, 0] }, limits), /geometry/)
  assert.throws(() => measureDockContact(approach, { ...target, positionM: [Infinity, 0, 0] }, limits), /geometry/)
  assert.throws(() => measureDockContact(approach, target, { ...limits, axisErrorRad: NaN }), /contact limits/)
})

test('rigid port sampling includes tangential speed for a rotating mount', () => {
  const { sampleDockPort } = require('../../dist/docking/contact')
  const body = { version: 1, kind: 'open-space', regionId: 'fixture-region', supportId: 'fixture-inertial',
    gravityModelId: 'fixture-gravity', position: [10, 20, 30], velocity: [7, 0, 0],
    angularVelocity: [0, 0, 2], orientation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] }
  const mount = { body, tick: { tick: '9', fence: 1 }, bodyKind: 'ship', bodyId: 'ship-a', portId: 'port-a',
    interfaceId: 'fixture-port', operational: true, occupied: false,
    localOffsetM: [3, 0, 0], localOutward: [1, 0, 0], localUp: [0, 0, 1] }
  const sample = sampleDockPort(mount)
  const near = (actual, expected) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-12))
  near(sample.positionM, [10, 23, 30])
  near(sample.pointVelocityMps, [1, 0, 0])
  near(sample.outward, [0, 1, 0])
  assert.throws(() => sampleDockPort({ ...mount, localOffsetM: [0, NaN, 0] }), /Invalid docking mount/)
})
