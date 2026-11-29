export const TERRAIN_CHUNK_CELLS = 8
export const TERRAIN_VIEW_CHUNKS = 5
export const TERRAIN_PATCH_CELLS = TERRAIN_CHUNK_CELLS * TERRAIN_VIEW_CHUNKS
export const TERRAIN_CHUNK_LIMIT = TERRAIN_VIEW_CHUNKS ** 2 + 1

export interface TerrainPatch {
  readonly x: number
  readonly y: number
  readonly step: number
  readonly count: number
}

/** A square rotated viewport fits inside the visible 5×5 chunk window.
 * Round to the nearest chunk centre so the spare four cells cover the shift. */
export function terrainPatch(cx: number, cy: number, width: number, height: number, pixelsPerM: number): TerrainPatch {
  const step = 2 * Math.max(1, 2 ** Math.ceil(Math.log2(Math.hypot(width, height) / pixelsPerM / 64)))
  const span = TERRAIN_CHUNK_CELLS * step
  const origin = (centre: number) => (Math.round(centre / span) * TERRAIN_CHUNK_CELLS - TERRAIN_PATCH_CELLS / 2) * step
  return { x: origin(cx), y: origin(cy), step, count: TERRAIN_PATCH_CELLS + 1 }
}

/** Only the visible window and one next chunk retain art buffers. Motion
 * guides preload without altering visible data or traversal authority. */
export class TerrainChunks<T> {
  private namespace = ''
  private entries = new Map<string, T>()
  private previous?: TerrainPatch

  update(namespace: string, patch: TerrainPatch, build: (x: number, y: number) => T) {
    let evicted = 0
    if (this.namespace !== namespace || this.previous?.step !== patch.step) {
      evicted = this.entries.size
      this.namespace = namespace
      this.entries.clear()
      this.previous = undefined
    }
    const { x, y, step } = patch
    const span = TERRAIN_CHUNK_CELLS * step
    const visible = Array.from({ length: TERRAIN_VIEW_CHUNKS ** 2 }, (_, i) =>
      [x + i % TERRAIN_VIEW_CHUNKS * span, y + Math.floor(i / TERRAIN_VIEW_CHUNKS) * span] as const)
    const dx = x - (this.previous?.x ?? x)
    const dy = y - (this.previous?.y ?? y)
    const midpoint = Math.floor(TERRAIN_VIEW_CHUNKS / 2) * span
    const adjacent = Math.abs(dx) >= Math.abs(dy)
      ? [x + (dx < 0 ? -1 : TERRAIN_VIEW_CHUNKS) * span, y + midpoint] as const
      : [x + midpoint, y + (dy < 0 ? -1 : TERRAIN_VIEW_CHUNKS) * span] as const
    const key = (point: readonly [number, number]) => point.join(':')
    const keep = new Set([...visible, adjacent].map(key))
    let generated = 0, reused = 0
    for (const old of this.entries.keys()) {
      if (keep.has(old)) continue
      this.entries.delete(old)
      evicted++
    }
    const get = (point: readonly [number, number]) => {
      const id = key(point)
      const cached = this.entries.get(id)
      if (cached !== undefined) {
        reused++
        return cached
      }
      const chunk = build(...point)
      this.entries.set(id, chunk)
      generated++
      return chunk
    }
    const chunks = visible.map(get)
    get(adjacent)
    this.previous = patch
    return { chunks, stats: { visible: chunks.length, retained: this.entries.size, generated, reused, evicted, stepMetres: step } }
  }
}
