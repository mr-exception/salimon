const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { createFlightKernel } = require('../../dist/flight/kernel')
const { createRelativeFlight } = require('../../dist/flight/relative-flight')
const { openVesperFlightKernel } = require('../../dist/flight/vesper-flight-kernel')

const reference = { id: 'test', revision: 1, frameId: 'local', bodyIds: ['ground'] }
const kernel = createFlightKernel({ schemaVersion: 1, id: 'test', revision: 1, frameId: 'local',
  originEpochS: 0, validFromS: 0, validThroughS: 10, bodies: [{ id: 'ground', muM3PerS2: 1e-18, radiusM: 5,
    centerAtEpochM: [0, 0, 0], velocityMps: [0, 0, 0], terrain: [] }] }, reference)
const ship = { frameId: 'local', epochS: 0, positionM: [0, 0, 20], velocityMps: [0, 0, 0], massKg: 100 }

test('Core moves a ship only by the impulse its paid energy buys', () => {
  const coast = kernel.step(ship, 1)
  assert.equal(coast.kind, 'advanced')
  assert.equal(coast.usedJ, 0)
  const powered = kernel.step(ship, 1, { direction: [0, 0, 1], powerW: 200, fundedJ: 100 })
  assert.equal(powered.usedJ, 100)
  assert.deepEqual(powered.impulseNs, [0, 0, 100])
  assert.ok(Math.abs(powered.state.velocityMps[2] - 1) < 1e-12)
  assert.throws(() => kernel.step(ship, 1, { direction: [0, 0, 1], powerW: 200, fundedJ: 201 }), RangeError)
})

test('A fast step stops at the surface instead of passing through it', () => {
  const hit = kernel.step({ ...ship, velocityMps: [0, 0, -100] }, 1)
  assert.equal(hit.kind, 'contact')
  assert.equal(hit.contact.bodyId, 'ground')
  assert.ok(Math.abs(hit.state.positionM[2] - 5) < 1e-6)
})

test('Compiled Core opens the published Vesper flight source', async () => {
  const publication = name => readFileSync(join(__dirname, '../../dist/world/publications', name), 'utf8')
  const vesper = await openVesperFlightKernel(publication('starting-world-v1.json'), publication('starting-motion-v1.json'))
  assert.equal(vesper.frameId, 'vesper-v1-translating-tt')
  assert.ok(Math.hypot(...vesper.gravity([0, 3_100_000, 0], 0)) > 0)
  assert.equal(typeof createRelativeFlight, 'function')
})
