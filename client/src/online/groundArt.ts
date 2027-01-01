import { LANDING_SITE } from '../../../core/src/world/landing-pad.ts'
import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import type { GroundChart } from '../../../core/src/world/ground.ts'
import { surfaceArtHash } from '../rendering/surfaceObjects.ts'
import { groundFrameOf } from './world.ts'
import type { PublishedWorld } from './worlds.ts'

const cellM = 9
const unit = (key: string) => surfaceArtHash(key) / 0x100000000

/** The cells of stones around a spot, as the first and last column and row. */
export type StoneCells = readonly [number, number, number, number]
export const stoneCells = ([x, y]: Point2, halfWidthM: number, halfHeightM: number): StoneCells =>
  [Math.floor((x - halfWidthM) / cellM) - 1, Math.floor((x + halfWidthM) / cellM), Math.floor((y - halfHeightM) / cellM) - 1, Math.floor((y + halfHeightM) / cellM)]

/** Decorative stones that make movement visible on the ground. On one chart every client draws the same ones,
 * and none of them has collision or holds a resource. The slopes around the starting zone have none, because nobody walks there. */
export function groundStones(world: PublishedWorld, chart: GroundChart, [left, right, top, bottom]: StoneCells) {
  const frame = groundFrameOf(world, chart), zoneCells = Math.ceil(world.walkLimitM / cellM), stones = []
  for (let column = left; column <= right; column++) for (let row = top; row <= bottom; row++) {
    const inZone = column >= -zoneCells && column < zoneCells && row >= -zoneCells && row < zoneCells
    if (!chart.id && !inZone && Math.hypot(column, row) * cellM < LANDING_SITE.closedRadiusM) continue
    const id = `${frame}:${column}:${row}`
    stones.push({ id, x: (column + unit(id + ':x')) * cellM, y: (row + unit(id + ':y')) * cellM, sizeM: .14 + .24 * unit(id + ':size'),
      angle: 360 * unit(id + ':angle'), dark: unit(id + ':dark') > .7 })
  }
  return stones
}
