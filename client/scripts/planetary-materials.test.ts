import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { authoringSources, readAssetRegistry } from './asset-sources.ts'
import { terrainTilePng } from './planetary-material-sources.ts'
import { geologicalDefinition, GEOLOGICAL_PLANET_DEFINITIONS } from '../src/planetDefinition.ts'
import { sampleGeology } from '../src/planetGeology.ts'
import { materialTileTone, planetaryMaterialFamilies, planetaryMaterialRecipe, TERRAIN_TILE_PIXELS,
  TERRAIN_VARIATIONS } from '../src/rendering/planetaryMaterials.ts'

test('planetary material recipes are versioned and reproduce independent canonical fixtures', () => {
  const expected = ['35dfb0aa259f65ba', 'dccd173853b4fafe', 'b3a1dee454bcadfd']
  const recipes = GEOLOGICAL_PLANET_DEFINITIONS.map(definition => planetaryMaterialRecipe(definition))
  assert.deepEqual(recipes.map(recipe => recipe.digest), expected)
  assert.deepEqual([...GEOLOGICAL_PLANET_DEFINITIONS].reverse().map(definition =>
    planetaryMaterialRecipe({ ...definition }).digest), [...expected].reverse())
  for (const recipe of recipes) {
    assert.deepEqual(Object.keys(recipe.materials), planetaryMaterialFamilies)
    assert.equal(recipe.visual.algorithm, 'planetary-material:v1')
    assert.ok(Object.isFrozen(recipe.materials.rock.color))
    assert.ok(recipe.materials.rock.variant >= 0 && recipe.materials.rock.variant < TERRAIN_VARIATIONS)
  }
})

test('visual variation leaves published geology and physical identifiers untouched', () => {
  const definition = geologicalDefinition('vesper-moon')
  const location = { bodyId: definition.bodyId, radialM: [0, definition.radiusM + 5, 0] as const }
  const before = sampleGeology(location, definition)
  const first = planetaryMaterialRecipe(definition)
  const second = planetaryMaterialRecipe(definition, 'fedcba9876543210')
  assert.notEqual(first.digest, second.digest)
  assert.notDeepEqual(first.materials, second.materials)
  assert.deepEqual(first.physical, second.physical)
  assert.deepEqual(sampleGeology(location, definition), before)
  assert.throws(() => planetaryMaterialRecipe(definition, '-1'), /Visual seed/)
  assert.throws(() => planetaryMaterialRecipe({ ...definition, digest: 'forged' }), /version\/hash/)
})

test('registered material tiles reproduce their editable source and wrap on both axes', () => {
  const registry = readAssetRegistry()
  for (const family of planetaryMaterialFamilies) {
    const entry = registry.assets.find(asset => asset.id === `terrain.${family}`)!
    assert.ok(entry.provenance.redistributable)
    assert.equal(entry.parts.length, TERRAIN_VARIATIONS)
    const variants = new Set<string>()
    for (let variant = 0; variant < TERRAIN_VARIATIONS; variant++) {
      const tile = terrainTilePng(family, variant)
      const { data, width, height } = PNG.sync.read(tile)
      assert.equal(width, TERRAIN_TILE_PIXELS)
      assert.equal(height, width)
      const source = PNG.sync.read(readFileSync(new URL(entry.parts[variant]!.source, authoringSources)))
      assert.deepEqual(source.data, data, `${family} variation ${variant}`)
      variants.add(data.toString('base64'))
      for (const coordinate of [0, .0625, .375, .9375, 1]) {
        assert.equal(materialTileTone(family, variant, 0, coordinate), materialTileTone(family, variant, 1, coordinate))
        assert.equal(materialTileTone(family, variant, coordinate, -1), materialTileTone(family, variant, coordinate, 0))
      }
    }
    assert.equal(variants.size, TERRAIN_VARIATIONS)
  }
})
