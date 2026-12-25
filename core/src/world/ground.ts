import type { Point2 } from '../movement/scout-geometry.ts'
import { cross, dot, length, normal, scale, sub, type Vec3 } from './vector.ts'

/** Flat axes for the ground around one spot of a planet. X runs along `right` and Y along `down`, as on a map.
 * A landed Scout's bow points against `down`, so its own axes are parallel to these. */
export interface GroundChart {
  readonly id: string
  /** Unit directions from the planet's centre. */
  readonly up: Vec3
  readonly right: Vec3
  readonly down: Vec3
}

/** Charts cover the planet in cells of this size. */
const cellM = 2_000
/** Farther than this from a chart's own spot, its axes say too little about the ground. */
const chartReachM = 4_000
const zoneChart: GroundChart = { id: '', up: [0, 1, 0], right: [1, 0, 0], down: [0, 0, 1] }

/** The faces of a cube around the planet, with the direction of growing X on each. */
const faces: Readonly<Record<string, readonly [Vec3, Vec3]>> = {
  xp: [[1, 0, 0], [0, 0, 1]], xn: [[-1, 0, 0], [0, 0, 1]],
  yp: [[0, 1, 0], [1, 0, 0]], yn: [[0, -1, 0], [1, 0, 0]],
  zp: [[0, 0, 1], [1, 0, 0]], zn: [[0, 0, -1], [1, 0, 0]],
}
const faceNames = [['xp', 'xn'], ['yp', 'yn'], ['zp', 'zn']] as const

export interface GroundRules {
  readonly radiusM: number
  /** Walking inside the starting zone stops at this distance from its centre. */
  readonly zoneLimitM: number
  /** Walking outside it stops at this distance. The slopes between the two are too steep. */
  readonly outerLimitM: number
}

/** The axes in which people walk anywhere on a planet. They only depend on where someone is, so Core and
 * every browser agree on them. The starting zone lies on +Y and keeps its published axes. */
export function openCharts(radiusM: number) {
  const mostCells = Math.ceil(radiusM / cellM) + 1

  function cell(face: string, i: number, j: number): GroundChart {
    if (face === 'yp' && !i && !j) return zoneChart
    const [out, side] = faces[face]!, other = cross(side, out)
    const up = normal([0, 1, 2].map(axis => radiusM * out[axis]! + cellM * (i * side[axis]! + j * other[axis]!)) as unknown as Vec3)
    const right = normal(sub(side, scale(up, dot(side, up))))
    return { id: `${face}:${i}:${j}`, up, right, down: cross(right, up) }
  }

  /** The chart of the cell around a position. */
  function chartAt(position: Vec3): GroundChart {
    const sizes = position.map(Math.abs), axis = sizes.indexOf(Math.max(...sizes))
    const face = faceNames[axis]![position[axis]! > 0 ? 0 : 1], [out, side] = faces[face]!
    const share = radiusM / dot(position, out) / cellM
    return cell(face, Math.round(dot(position, side) * share), Math.round(dot(position, cross(side, out)) * share))
  }

  /** The chart with this identity, or nothing when there is none. */
  function chartOf(id: string): GroundChart | undefined {
    if (id === zoneChart.id) return zoneChart
    const [, face, i, j] = /^([xyz][pn]):(-?\d{1,5}):(-?\d{1,5})$/.exec(id) ?? []
    if (face === undefined || Math.abs(Number(i)) > mostCells || Math.abs(Number(j)) > mostCells) return
    const chart = cell(face, Number(i), Number(j))
    return chart.id === id ? chart : undefined
  }

  /** Where a position is on a chart, or nothing when it is too far away for it. */
  function pointOn({ up, right, down }: GroundChart, position: Vec3): Point2 | undefined {
    const height = dot(position, up)
    if (length(sub(position, scale(up, height))) > chartReachM || height <= 0) return
    const share = radiusM / height
    return [dot(position, right) * share, dot(position, down) * share]
  }

  /** The direction from the planet's centre to a point of a chart. It is not a unit vector. */
  const directionOf = ({ up, right, down }: GroundChart, [x, y]: Point2): Vec3 =>
    [0, 1, 2].map(axis => up[axis]! * radiusM + right[axis]! * x + down[axis]! * y) as unknown as Vec3

  return { chartAt, chartOf, pointOn, directionOf }
}

/** The charts of a planet, with the ground on which people may walk. */
export function openGround({ radiusM, zoneLimitM, outerLimitM }: GroundRules) {
  const charts = openCharts(radiusM), { pointOn } = charts

  /** How far a point is beyond the ground where people walk. Zero or less is allowed. */
  function beyondWalking(chart: GroundChart, start: Point2): (point: Point2) => number {
    const centre = pointOn(chart, zoneChart.up.map(value => value * radiusM) as unknown as Vec3)
    if (!centre) return () => -Infinity
    const fromCentre = ([x, y]: Point2) => Math.hypot(x - centre[0], y - centre[1])
    return fromCentre(start) < (zoneLimitM + outerLimitM) / 2 ? point => fromCentre(point) - zoneLimitM : point => outerLimitM - fromCentre(point)
  }

  return { ...charts, radiusM, beyondWalking }
}
export type Ground = ReturnType<typeof openGround>
