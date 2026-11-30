import type { Entity2D } from '../topDownRuntime.ts'

export type SurfaceObjectArt = {
  family: 'rock' | 'stones' | 'mineral' | 'colony' | 'mat'
  variant: number
  stage: 'intact' | 'worked' | 'remnant'
}

/** Bounded visual variation. Never use this hash for placement or resource identity. */
export function surfaceArtHash(key: string) {
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193)
  return (hash ^ (hash >>> 16)) >>> 0
}

export function surfaceObjectArt(entity: Entity2D, remaining?: number, initial?: number): SurfaceObjectArt | undefined {
  let family: SurfaceObjectArt['family']
  switch (entity.appearance) {
    case 'rock': case 'stones': case 'mineral': family = entity.appearance; break
    case 'flora': family = entity.source?.kind === 'biological' ? 'colony' : 'mat'; break
    default: return undefined
  }
  const stage = entity.source && remaining === 0 ? 'remnant'
    : entity.source && remaining !== undefined && initial !== undefined && remaining < initial ? 'worked' : 'intact'
  return { family, variant: surfaceArtHash(entity.id) % 3, stage }
}
