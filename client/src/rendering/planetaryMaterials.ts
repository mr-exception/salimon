import { definitionDigest, planetDefinition, type PlanetReference } from '../planetDefinition.ts'
import type { Vec3 } from '../math.ts'

export const TERRAIN_VARIATIONS = 3
export const TERRAIN_TILE_METRES = 8
export const TERRAIN_TILE_DENSITY = 8
export const TERRAIN_TILE_PIXELS = TERRAIN_TILE_METRES * TERRAIN_TILE_DENSITY

// Pigments are display colours, not body classifications or resource evidence.
export const PLANETARY_MATERIALS = {
  rock: { color: [139, 135, 123], repeat: [4, 6], relief: 13 },
  sand: { color: [181, 157, 119], repeat: [3, 9], relief: 9 },
  dust: { color: [167, 147, 128], repeat: [6, 7], relief: 7 },
  ice: { color: [189, 211, 215], repeat: [2, 7], relief: 11 },
  basalt: { color: [100, 106, 104], repeat: [5, 5], relief: 14 },
  organic: { color: [126, 108, 108], repeat: [4, 4], relief: 12 },
} as const
export type PlanetaryMaterial = keyof typeof PLANETARY_MATERIALS
export const planetaryMaterialFamilies = Object.freeze(Object.keys(PLANETARY_MATERIALS) as PlanetaryMaterial[])

export interface MaterialChoice {
  readonly assetId: `terrain.${PlanetaryMaterial}`
  readonly variant: number
  readonly quarterTurns: number
  readonly tint: number
  readonly color: Vec3
}

export function planetaryMaterialRecipe(reference: PlanetReference, visualSeed?: string) {
  const definition = planetDefinition(reference.bodyId, reference)
  const seed = visualSeed === undefined ? definition.domains.visual.seed : visualSeed
  if (typeof seed !== 'string' || !/^[0-9a-f]{16}$/.test(seed)) throw new Error('Visual seed must be 16 lowercase hexadecimal digits')
  const physical = Object.freeze({
    bodyId: definition.bodyId, version: definition.version,
    terrain: definition.domains.terrain.digest, geology: definition.domains.geology.digest,
  })
  const visual = Object.freeze({ seed, algorithm: 'planetary-material:v1' as const })
  const materials = {} as Record<PlanetaryMaterial, MaterialChoice>
  for (const family of planetaryMaterialFamilies) {
    const key = definitionDigest({ physical, visual, family })
    const variant = Number.parseInt(key.slice(0, 4), 16) % TERRAIN_VARIATIONS
    const quarterTurns = Number.parseInt(key.slice(4, 6), 16) % 4
    const tint = Number.parseInt(key.slice(6, 8), 16) % 7 - 3
    const [r, g, b] = PLANETARY_MATERIALS[family].color
    materials[family] = Object.freeze({ assetId: `terrain.${family}`, variant, quarterTurns, tint,
      color: Object.freeze([r + tint, g + tint, b + tint] as const) })
  }
  const recipe = { schemaVersion: 1 as const, physical, visual, materials: Object.freeze(materials) }
  return Object.freeze({ ...recipe, digest: definitionDigest(recipe) })
}

export type PlanetaryMaterialRecipe = ReturnType<typeof planetaryMaterialRecipe>

const TAU = 2 * Math.PI

/** Smooth, periodic lattice noise. Frequency is expressed in whole cells per
 * repeat, so wrapping applies to the neighbouring cell at every tile edge. */
function tileNoise(u: number, v: number, columns: number, rows: number, salt: number): number {
  const x = u * columns, y = v * rows
  const col = Math.floor(x), row = Math.floor(y)
  const ease = (n: number) => n * n * (3 - 2 * n)
  const tx = ease(x - col), ty = ease(y - row)
  const corner = (i: number, j: number) => {
    const key = Math.imul(i % columns + 1, 0x45d9f3b) ^ Math.imul(j % rows + 1, 0x27d4eb2d) ^ Math.imul(salt, 0x119de1f3)
    const hash = Math.imul(key ^ (key >>> 16), 0x45d9f3b)
    return ((hash ^ (hash >>> 16)) >>> 0) / 0x7fffffff - 1
  }
  const top = corner(col, row) * (1 - tx) + corner(col + 1, row) * tx
  const bottom = corner(col, row + 1) * (1 - tx) + corner(col + 1, row + 1) * tx
  return top * (1 - ty) + bottom * ty
}

/** Periodic neutral albedo shared by offline tiles and terrain composition.
 * Coordinates are measured in repeats and may lie anywhere on the plane. */
export function materialTileTone(family: PlanetaryMaterial, variant: number, u: number, v: number): number {
  const { repeat: [columns, rows], relief } = PLANETARY_MATERIALS[family]
  const salt = variant + 1
  u -= Math.floor(u)
  v -= Math.floor(v)
  const field = tileNoise(u, v, columns, rows, salt)
  const grain = tileNoise(u, v, 21, 19, salt + 7)
  const drift = tileNoise(u, v, 3, 4, salt + 11)
  switch (family) {
    case 'rock':
      return relief * (.6 * field + .25 * drift + .15 * grain)
    case 'sand': {
      const ripple = Math.sin(TAU * (u + 4 * v) + 1.5 * drift + salt)
      return relief * (.46 * ripple + .32 * field + .22 * grain)
    }
    case 'dust':
      return relief * (.58 * drift + .25 * grain + .17 * field)
    case 'ice': {
      const seam = Math.max(0, 1 - 4 * Math.abs(Math.sin(TAU * (u + 2 * v) + 2 * drift + salt)))
      return relief * (.58 * field + .28 * drift - .5 * seam)
    }
    case 'basalt': {
      const fracture = Math.max(0, 1 - 6 * Math.abs(field + .3 * drift))
      return relief * (.43 * drift + .23 * grain - .6 * fracture)
    }
    case 'organic': {
      const mottling = Math.max(0, Math.min(1, (field + .36 * drift + .25) * 2))
      return relief * (.8 * mottling + .22 * grain - .45)
    }
  }
}
