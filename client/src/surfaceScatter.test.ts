import assert from 'node:assert/strict'
import { test } from 'node:test'
import { geologicalDefinition, planetDefinition } from './planetDefinition.ts'
import { nearbySurfaceRegions, surfaceRegion } from './surfaceCoordinates.ts'
import { surfaceScatter } from './rendering/surfaceScatter.ts'

test('decoration is bounded, cell-owned and independent of adjacency and lookup order', () => {
  const definition = geologicalDefinition('vesper-moon')
  const centre = surfaceRegion({ bodyId: definition.bodyId, radialM: [definition.radiusM + 5, 0, 0] }, definition)
  const regions = nearbySurfaceRegions(centre)
  const build = (region: typeof centre) => surfaceScatter(region, definition.domains.visual.seed)
  const scatter = regions.flatMap(build)
  assert.ok(scatter.length > 0 && scatter.length <= regions.length * 16)
  assert.equal(new Set(scatter.map(stone => stone.id)).size, scatter.length)
  assert.deepEqual([...regions].reverse().flatMap(build).sort((a, b) => a.id.localeCompare(b.id)),
    [...scatter].sort((a, b) => a.id.localeCompare(b.id)))
  for (const stone of scatter) assert.ok(stone.id.startsWith(surfaceRegion(stone.location, definition).id + ':'))
  const legacy = planetDefinition(definition.bodyId)
  assert.deepEqual(surfaceScatter(surfaceRegion({ bodyId: legacy.bodyId, radialM: centre.centre }, legacy), legacy.domains.visual.seed), [])
})
