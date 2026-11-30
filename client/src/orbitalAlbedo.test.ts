import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scale } from './math.ts'
import { geologicalDefinition, planetDefinition } from './planetDefinition.ts'
import { sampleGeology } from './planetGeology.ts'
import { SURFACE_SHELL_MARGIN_M } from './surfaceCoordinates.ts'
import { terrainPigment } from './terrainIllustration.ts'
import { planetaryMaterialRecipe } from './rendering/planetaryMaterials.ts'
import { buildOrbitalAlbedo, orbitalDirection, orbitalSlot, ORBITAL_WIDTH, ORBITAL_HEIGHT,
  ORBITAL_STRIDE, ORBITAL_ROWS } from './rendering/orbitalAlbedo.ts'

test('orbital albedo uses the walking recipe at the same physical point and wraps its seams', () => {
  const definition = geologicalDefinition('vesper-moon')
  const recipe = planetaryMaterialRecipe(definition)
  const atlas = buildOrbitalAlbedo(definition)
  const texel = (x: number, y: number) => Array.from(atlas.subarray((y * ORBITAL_STRIDE + x) * 4, (y * ORBITAL_STRIDE + x + 1) * 4))
  assert.equal(atlas.length, ORBITAL_STRIDE * ORBITAL_ROWS * 4)
  for (const [x, y] of [[5, 3], [10, 16], [52, 16], [27, 31]]) {
    const radialM = scale(orbitalDirection(x!, y!), definition.radiusM + SURFACE_SHELL_MARGIN_M)
    const geology = sampleGeology({ bodyId: definition.bodyId, radialM }, definition)
    const walking = terrainPigment(geology, radialM, recipe, definition.radiusM * Math.PI / ORBITAL_HEIGHT)
    const color = texel(x! + 1, y! + 1)
    assert.deepEqual(color.slice(0, 3), walking.map(value => Math.round(255 * ((value / 255 + .055) / 1.055) ** 2.4)))
    assert.equal(color[3], 255)
  }
  assert.notDeepEqual(texel(11, 17), texel(53, 17))
  for (let y = 0; y < ORBITAL_ROWS; y++) {
    assert.deepEqual(texel(0, y), texel(ORBITAL_WIDTH, y))
    assert.deepEqual(texel(ORBITAL_WIDTH + 1, y), texel(1, y))
  }
  assert.deepEqual(texel(16, 0), texel(16, 1))
  assert.deepEqual(texel(16, ORBITAL_ROWS - 1), texel(16, ORBITAL_ROWS - 2))
  assert.deepEqual(buildOrbitalAlbedo(definition), atlas)
  assert.equal(orbitalSlot(undefined), 0)
  assert.equal(orbitalSlot(planetDefinition(definition.bodyId)), 0)
  assert.equal(orbitalSlot({ ...definition, bodyId: 'unpublished' }), 0)
  assert.ok(orbitalSlot(definition) > 0)
})
