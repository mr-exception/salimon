import { surfaceArtHash } from '../rendering/surfaceObjects.ts'
import { onlineCatalog } from './world.ts'

const cellM = 9
const unit = (key: string) => surfaceArtHash(key) / 0x100000000

/** Decorative stones that make movement visible on the flat landing zone. Every client draws the same ones,
 * and none of them has collision or holds a resource. */
export const groundStones = (() => {
  const cells = Math.ceil(onlineCatalog.walkLimitM / cellM)
  const range = Array.from({ length: cells * 2 }, (_, index) => index - cells)
  return range.flatMap(column => range.map(row => {
    const id = `${onlineCatalog.groundFrame}:${column}:${row}`
    return { id, x: (column + unit(id + ':x')) * cellM, y: (row + unit(id + ':y')) * cellM, sizeM: .14 + .24 * unit(id + ':size'),
      angle: 360 * unit(id + ':angle'), dark: unit(id + ':dark') > .7 }
  }))
})()
