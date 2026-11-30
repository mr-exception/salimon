import assert from 'node:assert/strict'
import { test } from 'node:test'
import { translate } from './coordinates.ts'
import { SAMPLE_BODIES } from './sampleUniverse.ts'
import { startingSurface } from './surfaceSite.ts'
import { surfaceRegion } from './surfaceCoordinates.ts'
import { surfaceDaylight } from './rendering/stellarLighting.ts'

test('surface light follows measured stellar direction and published rotation, with no inferred cycle', () => {
  const address = startingSurface()
  const chart = surfaceRegion(address, address.definition)
  const body = SAMPLE_BODIES.find(item => item.id === address.bodyId)!
  const star = { ...SAMPLE_BODIES[0]!, position: translate(body.position, [0, 1_000_000, 0]) }
  assert.equal(surfaceDaylight(body, star, chart, 0, 0)?.elevation, 1)
  assert.deepEqual(surfaceDaylight(body, star, chart, 0, 60), surfaceDaylight(body, star, chart, 0, 0))
  const rotating = { ...body, angularVelocityRadps: [Math.PI, 0, 0] as const }
  assert.equal(surfaceDaylight(rotating, star, chart, 0, 60)?.elevation, -1)
  assert.equal(surfaceDaylight(body, undefined, chart, 0, 0), undefined)
})
