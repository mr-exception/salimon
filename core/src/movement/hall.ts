import type { Station } from '../world/station.ts'
import { SCOUT_ENTRY_HALF_WIDTH_M, SCOUT_PORT_M, type Point2 } from './scout-geometry.ts'
import type { Placing } from './step.ts'
import { WALK_RADIUS_M, type SurfaceObstacle } from './surface-physics.ts'

/** The walls and openings of a station, in the axes of its deck: x to its right and y aft, as in a Scout. */
type Hall = Pick<Station, 'hall' | 'ports' | 'portM'>

/** The inside of a Scout's side walls. */
const cabinHalfM = 2.5

/** Where a docked Scout is on the deck. Its aft opening meets the port. */
export function mooringAt({ ports, portM }: Hall, portId: string): Placing {
  const port = ports.find(({ id }) => id === portId)
  if (!port) throw Error('Unknown station port')
  const [x, y] = port.side, awayM = portM + SCOUT_PORT_M, turned = y < 0 ? undefined : y > 0 ? 2 : x > 0 ? 1 : 3
  return { at: [x * awayM || 0, y * awayM || 0], ...(turned && { turned }) }
}

/** What stands in the way in the hall. An opening is shut while no Scout is docked there. */
export function hallSolids({ hall: { halfM, wallM }, ports }: Hall, docked: readonly string[]): readonly SurfaceObstacle[] {
  const wall = (id: string, [sideX, sideY]: Point2, from: number, to: number): SurfaceObstacle => {
    const out = halfM + wallM / 2, along = (from + to) / 2, long = (to - from) / 2
    return sideX ? { id, x: sideX * out, y: along, halfWidth: wallM / 2, halfHeight: long } : { id, x: along, y: sideY * out, halfWidth: long, halfHeight: wallM / 2 }
  }
  const end = halfM + wallM, open = SCOUT_ENTRY_HALF_WIDTH_M
  return ([[0, -1], [1, 0], [0, 1], [-1, 0]] as const).flatMap(side => {
    const port = ports.find(entry => entry.side[0] === side[0] && entry.side[1] === side[1]), id = 'hall:' + (port?.id ?? side)
    if (!port) return [wall(id, side, -end, end)]
    return [wall(id + ':left', side, -end, -open), wall(id + ':right', side, open, end), ...(docked.includes(port.id) ? [] : [wall(id + ':shut', side, -open, open)])]
  })
}

/** How far a point is beyond the floor of the hall and of the Scouts docked there. Whoever still stood in an opening when
 * its Scout left can only step back inside. */
export function beyondHall({ hall: { halfM }, ports, portM }: Hall, docked: readonly string[]) {
  const sides = ports.filter(({ id }) => docked.includes(id)).map(({ side }) => side)
  return ([x, y]: Point2) => {
    const onward = sides.some(([sideX, sideY]) => {
      const outM = sideX * x + sideY * y, asideM = Math.abs(sideX ? y : x)
      return outM > 0 && asideM <= (outM > portM ? cabinHalfM : SCOUT_ENTRY_HALF_WIDTH_M)
    })
    return onward ? 0 : Math.max(0, Math.abs(x) - halfM + WALK_RADIUS_M, Math.abs(y) - halfM + WALK_RADIUS_M)
  }
}
