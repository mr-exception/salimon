import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { PLANETARY_MATERIALS, planetaryMaterialFamilies, TERRAIN_VARIATIONS, TERRAIN_TILE_PIXELS,
  materialTileTone, type PlanetaryMaterial } from '../src/rendering/planetaryMaterials.ts'
import { authoringSources } from './asset-sources.ts'

export function terrainTilePng(family: PlanetaryMaterial, variant: number): Buffer {
  const size = TERRAIN_TILE_PIXELS
  const image = new PNG({ width: size, height: size })
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tone = materialTileTone(family, variant, x / size, y / size)
      const offset = (y * size + x) * 4
      PLANETARY_MATERIALS[family].color.forEach((value, channel) => {
        image.data[offset + channel] = Math.round(value + tone)
      })
      image.data[offset + 3] = 255
    }
  }
  return PNG.sync.write(image)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const terrain = new URL('terrain/', authoringSources)
  await mkdir(terrain, { recursive: true })
  for (const family of planetaryMaterialFamilies) {
    for (let variant = 0; variant < TERRAIN_VARIATIONS; variant++) {
      await writeFile(new URL(`${family}-${variant + 1}.png`, terrain), terrainTilePng(family, variant))
    }
  }
}
