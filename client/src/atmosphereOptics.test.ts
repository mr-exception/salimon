import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scatteredLight } from './rendering/atmosphereOptics.ts'

test('single scattering requires a valid column and fades out with graphics detail', () => {
  for (const depth of [undefined, 0, -1, NaN, Infinity]) assert.equal(scatteredLight(depth, 1, 1), undefined)
  assert.equal(scatteredLight(.28, 1, 0), undefined)
  assert.equal(scatteredLight(.28, NaN, 1), undefined)
  const air = scatteredLight(.28, 1, 1)!
  const dimmed = scatteredLight(.28, 1, .5)!
  assert.equal(air.opacity / 2, dimmed.opacity)
  assert.equal(air.fill, dimmed.fill)
  assert.ok(air.fill.endsWith(',255)'))
  assert.ok(scatteredLight(.1, 0, 1)!.opacity < air.opacity)
})
