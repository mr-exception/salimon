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
  const seed = visualSeed ?? definition.domains.visual.seed
  if (!/^[0-9a-f]{16}$/.test(seed)) throw new Error('Visual seed must be 16 lowercase hexadecimal digits')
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

/** Periodic neutral relief shared by offline tiles and terrain composition.
 * Coordinates are measured in repeats and may lie anywhere on the plane. */
export function materialTileTone(family: PlanetaryMaterial, variant: number, u: number, v: number): number {
  const material = PLANETARY_MATERIALS[family]
  const phase = (variant + 1) * 1.713
  const [x, y] = material.repeat
  u = (u - Math.floor(u)) * TAU
  v = (v - Math.floor(v)) * TAU
  const wave = Math.sin(u * x + v * y + phase)
  const cells = Math.cos(u * (y + 1) - v * x - phase) * Math.sin(v * (x + 2) + u)
  const grain = Math.sin(u * 13 - v * 11 + phase) * Math.sin(v * 14 + u * 9)
  // Different proportions of broad bands, intersecting striations and grain
  // are supplied by each material's repeat frequencies and contrast.
  return material.relief * (.51 * wave + .34 * cells + .15 * grain)
}
