import { AUTHORED_SURFACE } from '../authoredSurface.ts'
import { sampleGeology, WALK_MAX_SLOPE_RADIANS } from '../planetGeology.ts'
import { localToSurface, surfaceRegion, type SurfaceRegion } from '../surfaceCoordinates.ts'
import { surfaceArtHash } from './surfaceObjects.ts'

const unit = (key: string) => surfaceArtHash(key) / 0x100000000

/** One sparse, immutable candidate in each of sixteen slots per canonical cell.
 * Camera, LOD and load order never enter placement or trench/ice admission. */
export function surfaceScatter(region: SurfaceRegion, visualSeed: string) {
  if (region.definition.version !== 2 || region.id === AUTHORED_SURFACE.siteId) return []
  return Array.from({ length: 16 }, (_, slot) => {
    const id = `${region.id}:${slot}`, key = `${visualSeed}:${id}`
    const x = -24 + (slot % 4) * 16 + (unit(key + ':x') - .5) * 10
    const y = -24 + Math.floor(slot / 4) * 16 + (unit(key + ':y') - .5) * 10
    const location = localToSurface(region, [x, y])
    if (surfaceRegion(location, region.definition).id !== region.id) return []
    const terrain = sampleGeology(location, region.definition)
    if (terrain.groundType === 'authored-ground' || terrain.weights.ice > .7
      || terrain.slopeRadians >= WALK_MAX_SLOPE_RADIANS) return []
    const density = .13 + .32 * terrain.weights.highland + .4 * terrain.weights.fracture
    if (unit(key + ':density') >= density) return []
    return [{ id, location, sizeM: .18 + .3 * unit(key + ':size'), angle: 360 * unit(key + ':angle'),
      dark: terrain.weights.fracture > .5, lod: unit(key + ':lod') }]
  }).flat()
}
