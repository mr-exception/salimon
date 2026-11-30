import { scale } from '../math.ts'
import { GEOLOGICAL_PLANET_DEFINITIONS, planetDefinition, type PlanetReference } from '../planetDefinition.ts'
import { sampleGeology } from '../planetGeology.ts'
import { SURFACE_SHELL_MARGIN_M } from '../surfaceCoordinates.ts'
import { terrainPigment } from '../terrainIllustration.ts'
import { planetaryMaterialRecipe } from './planetaryMaterials.ts'

export const ORBITAL_WIDTH = 64
export const ORBITAL_HEIGHT = 32
export const ORBITAL_STRIDE = ORBITAL_WIDTH + 2
export const ORBITAL_ROWS = ORBITAL_HEIGHT + 2
export const ORBITAL_SLOTS = GEOLOGICAL_PLANET_DEFINITIONS.length

/** Slot zero is reserved for the ordinary unresolved/generic material. */
export function orbitalSlot(reference: PlanetReference | undefined) {
  return GEOLOGICAL_PLANET_DEFINITIONS.findIndex(definition => definition.digest === reference?.digest &&
    definition.bodyId === reference.bodyId && definition.version === reference.version) + 1
}

export function orbitalDirection(x: number, y: number) {
  const longitude = ((x + .5) / ORBITAL_WIDTH - .5) * 2 * Math.PI
  const latitude = ((y + .5) / ORBITAL_HEIGHT - .5) * Math.PI
  return [Math.cos(latitude) * Math.cos(longitude), Math.sin(latitude),
    Math.cos(latitude) * Math.sin(longitude)] as const
}

const linear = (value: number) => {
  const c = Math.max(0, Math.min(255, value)) / 255
  return Math.round(255 * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4))
}

/** Bounded albedo only. Location, scanner contacts and resource IDs never
 * become texture inputs. Gutters wrap longitude and clamp latitude. */
export function buildOrbitalAlbedo(reference: PlanetReference): Uint8Array {
  const definition = planetDefinition(reference.bodyId, reference)
  if (definition.version !== 2) throw Error('Orbital geology requires a published geological surface')
  const recipe = planetaryMaterialRecipe(definition)
  const pixels = new Uint8Array(ORBITAL_STRIDE * ORBITAL_ROWS * 4)
  const coarseMetres = definition.radiusM * Math.PI / ORBITAL_HEIGHT
  for (let y = 0; y < ORBITAL_HEIGHT; y++) {
    for (let x = 0; x < ORBITAL_WIDTH; x++) {
      const radialM = scale(orbitalDirection(x, y), definition.radiusM + SURFACE_SHELL_MARGIN_M)
      const geology = sampleGeology({ bodyId: definition.bodyId, radialM }, definition)
      const tint = terrainPigment(geology, radialM, recipe, coarseMetres)
      pixels.set([...tint.map(linear), 255], ((y + 1) * ORBITAL_STRIDE + x + 1) * 4)
    }
    const start = (y + 1) * ORBITAL_STRIDE * 4
    pixels.copyWithin(start, start + ORBITAL_WIDTH * 4, start + (ORBITAL_WIDTH + 1) * 4)
    pixels.copyWithin(start + (ORBITAL_WIDTH + 1) * 4, start + 4, start + 8)
  }
  const rowBytes = ORBITAL_STRIDE * 4
  pixels.copyWithin(0, rowBytes, 2 * rowBytes)
  pixels.copyWithin((ORBITAL_ROWS - 1) * rowBytes, (ORBITAL_ROWS - 2) * rowBytes, (ORBITAL_ROWS - 1) * rowBytes)
  return pixels
}
