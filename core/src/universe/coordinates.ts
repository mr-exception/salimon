import type { Vec3 } from '../world/vector'

/** The published cells of the galaxy are 2^40 m wide, so a place inside one is exact to about a tenth of a millimetre. */
export const CELL_M = 2 ** 40
/** A sector is a fixed cube of 2^16 cells, about 7.6 light-years wide. It only sorts records and never names where a body is now. */
export const SECTOR_CELLS = 2 ** 16
export const SECTOR_M = CELL_M * SECTOR_CELLS
export const LIGHT_YEAR_M = 9_460_730_472_580_800
export const PARSEC_M = 3.085677581491367e16
export const AU_M = 149_597_870_700
/** Farther than any place of the Milky Way, about 116,000 light-years from its centre. */
const farthestCell = 1_000_000_000

/** A place in the frame of the galaxy. Its origin is the galactic centre, the first axis points to the published place of the Sun,
 * the third one to the galactic north pole, and the axes do not turn. */
export interface GalacticPosition { readonly cell: Vec3; readonly offsetM: Vec3 }
export type SectorCoordinates = Vec3

export const frame = 'galactocentric-v1'
/** The published place of the solar barycentre at the reference epoch, 8.2 kpc from the centre. It is authored and no measurement. */
export const SUN: GalacticPosition = { cell: [230_000_000, 0, 0], offsetM: [0, 0, 0] }

const map = (value: Vec3, change: (item: number, axis: 0 | 1 | 2) => number): Vec3 => [change(value[0], 0), change(value[1], 1), change(value[2], 2)]

/** The one way to write a place: offsets lie in [-half a cell, half a cell). */
export function galacticPosition(cell: Vec3, offsetM: Vec3): GalacticPosition {
  const carried = map(offsetM, value => Math.floor((value + CELL_M / 2) / CELL_M))
  const result = { cell: map(cell, (value, axis) => value + carried[axis]), offsetM: map(offsetM, (value, axis) => value - carried[axis] * CELL_M + 0) }
  if (!isGalacticPosition(result)) throw Error('Place outside the galaxy')
  return result
}

export function isGalacticPosition(value: GalacticPosition): boolean {
  return value?.cell?.length === 3 && value.offsetM?.length === 3 && value.cell.every(cell => Number.isSafeInteger(cell) && Math.abs(cell) <= farthestCell) &&
    value.offsetM.every(offset => Number.isFinite(offset) && offset >= -CELL_M / 2 && offset < CELL_M / 2)
}

/** Move a place. The way is split first, so that a long one does not swallow the small offset. */
export function translated(place: GalacticPosition, byM: Vec3): GalacticPosition {
  const way = galacticPosition([0, 0, 0], byM)
  return galacticPosition(map(place.cell, (value, axis) => value + way.cell[axis]), map(place.offsetM, (value, axis) => value + way.offsetM[axis]))
}

/** The way from one place to another. Whole cells are subtracted exactly, so near places keep their precision. */
export const offsetBetween = (to: GalacticPosition, from: GalacticPosition): Vec3 =>
  map(to.cell, (value, axis) => (value - from.cell[axis]) * CELL_M + (to.offsetM[axis] - from.offsetM[axis]))
export const distanceBetween = (a: GalacticPosition, b: GalacticPosition) => Math.hypot(...offsetBetween(a, b))

export const sectorOf = ({ cell }: GalacticPosition): SectorCoordinates => map(cell, value => Math.floor(value / SECTOR_CELLS))
export const sectorKey = (sector: SectorCoordinates) => sector.join('_')
/** The corner of a sector with the smallest coordinates, one half cell before its first cell centre. */
export const sectorCorner = (sector: SectorCoordinates): GalacticPosition => ({ cell: map(sector, value => value * SECTOR_CELLS), offsetM: [-CELL_M / 2, -CELL_M / 2, -CELL_M / 2] })

/** Every sector that a cube around a place touches, in a fixed order. */
export function sectorsAround(center: GalacticPosition, radiusM: number, atMost = 100_000): SectorCoordinates[] {
  const low = sectorOf(translated(center, [-radiusM, -radiusM, -radiusM])), high = sectorOf(translated(center, [radiusM, radiusM, radiusM]))
  if ((high[0] - low[0] + 1) * (high[1] - low[1] + 1) * (high[2] - low[2] + 1) > atMost) throw RangeError('Region holds too many sectors')
  const sectors: SectorCoordinates[] = []
  for (let x = low[0]; x <= high[0]; x++) for (let y = low[1]; y <= high[1]; y++) for (let z = low[2]; z <= high[2]; z++) {
    const corner = offsetBetween(sectorCorner([x, y, z]), center)
    // Leave out the corners of the cube that the sphere does not reach.
    if (Math.hypot(...corner.map(at => Math.max(at, -at - SECTOR_M, 0))) <= radiusM) sectors.push([x, y, z])
  }
  return sectors
}
