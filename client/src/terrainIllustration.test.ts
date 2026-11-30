import {test} from 'node:test'
import assert from 'node:assert/strict'
import {contourTriangle,terrainPatch,terrainPigment} from './terrainIllustration.ts'
import {sampleGeology} from './planetGeology.ts'
import {geologicalDefinition} from './planetDefinition.ts'
import { planetaryMaterialRecipe } from './rendering/planetaryMaterials.ts'
import { TerrainChunks, TERRAIN_CHUNK_CELLS, TERRAIN_CHUNK_LIMIT } from './terrainChunks.ts'
import {surfaceRegion,localToSurface,surfaceToLocal,neighboringRegions} from './surfaceCoordinates.ts'

test('P04 physical pigments survive region edges, ordering and visual resolution',()=>{
  const d=geologicalDefinition('vesper-moon'),location={bodyId:d.bodyId,radialM:[0,d.radiusM+5,0] as const}
  const region=surfaceRegion(location,d),physical=localToSurface(region,[31,20])
  const paint=(p:typeof physical)=>terrainPigment(sampleGeology(p,d),p.radialM,planetaryMaterialRecipe(d))
  const expected=paint(physical)
  for(const neighbor of neighboringRegions(region))assert.deepEqual(paint(localToSurface(neighbor,surfaceToLocal(physical,neighbor))),expected)
  assert.deepEqual(paint(physical),expected)
  const warm=geologicalDefinition('caligo'),bare={bodyId:warm.bodyId,radialM:[warm.radiusM+5,0,0] as const}
  assert.ok(expected[2]!>expected[0]!)
  assert.notDeepEqual(expected,terrainPigment(sampleGeology(bare,warm),bare.radialM,planetaryMaterialRecipe(warm)))
})

test('P04 contours interpolate the same physical edge in either winding, with no saddle gap',()=>{
  assert.equal(contourTriangle([[0,0],[2,0],[2,2]],[0,2,2],1),'M1,0L1,1')
  assert.equal(contourTriangle([[0,0],[2,2],[0,2]],[0,2,0],1),'M1,1L1,2')
  assert.equal(contourTriangle([[0,0],[2,0],[0,2]],[0,0,0],1),'')
})

test('P04 all aspect/zoom rotations stay covered by a bounded 1681-sample patch',()=>{
  for(const [width,height] of [[1200,640],[1200,2400],[6000,640]])for(const zoom of [8,26,64])for(const [cx,cy] of [[0,0],[7.99,-.01],[500,-500]]) {
    const p=terrainPatch(cx!,cy!,width!,height!,zoom),radius=Math.hypot(width!,height!)/zoom/2
    assert.equal(p.count*p.count,1681)
    assert.ok(cx!-radius>=p.x && cx!+radius<=p.x+40*p.step)
    assert.ok(cy!-radius>=p.y && cy!+radius<=p.y+40*p.step)
  }
})

test('P04 physically clipped rock footprint has no offset shadow or detached cap',async()=>{
  const {gradeFootprint}=await import('./terrainIllustration.ts')
  assert.equal(gradeFootprint([[0,0],[2,0],[0,2]],[0,2,0],1),'M1,0L2,0L1,1Z')
  assert.equal(gradeFootprint([[0,0],[2,0],[0,2]],[0,0,0],1),'')
})

test('terrain chunks preload, reuse aligned neighbours, and release distant data across LOD', () => {
  const cache = new TerrainChunks<readonly [number, number]>()
  const patch = terrainPatch(0, 0, 1200, 640, 26)
  const span = TERRAIN_CHUNK_CELLS * patch.step
  const load = (x: number, y: number) => [x, y] as const
  const initial = cache.update('chart-a', patch, load)
  assert.equal(initial.chunks.length, 25)
  assert.equal(initial.stats.retained, TERRAIN_CHUNK_LIMIT)
  assert.equal(initial.stats.generated, TERRAIN_CHUNK_LIMIT)
  const east = cache.update('chart-a', { ...patch, x: patch.x + span }, load)
  assert.equal(east.chunks[0], initial.chunks[1])
  assert.equal(east.stats.evicted, 5)
  assert.equal(east.stats.generated, 5)
  assert.equal(east.stats.reused, 21)
  const returning = cache.update('chart-a', patch, load)
  assert.deepEqual(returning.chunks, initial.chunks)
  assert.equal(returning.stats.retained, TERRAIN_CHUNK_LIMIT)
  const nextLod = terrainPatch(0, 0, 1200, 640, 14)
  assert.ok(nextLod.step > patch.step)
  const zoom = cache.update('chart-a', nextLod, load)
  assert.equal(zoom.stats.generated, TERRAIN_CHUNK_LIMIT)
  assert.equal(zoom.stats.reused, 0)
  assert.equal(zoom.stats.evicted, TERRAIN_CHUNK_LIMIT)
  assert.equal(zoom.stats.retained, TERRAIN_CHUNK_LIMIT)
})
