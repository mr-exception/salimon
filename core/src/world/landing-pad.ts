import { add, cross, normal, scale, type Vec3 } from './vector.ts'

/** Ground that a starter Scout can land on. The owner approved these values on 2026-12-24. */
export const LANDING_SITE = {
  /** The hull with its margin and the apron behind the door fit this circle at any heading. */
  padRadiusM: 9, maxSlopeDeg: 8, maxBumpM: 0.5,
  /** Between the centres of ships and wrecks. */
  shipSpacingM: 32,
  /** Around the starting zone's centre only ships that start there may land. */
  closedRadiusM: 600,
} as const

interface PadTerrain {
  readonly radiusM: number
  elevationM(direction: Vec3): number
}

/** The ground under a landing pad: the tilt of its best-fitting plane, and the largest bump or dip from that plane. */
export function landingPad({ radiusM: planetM, elevationM }: PadTerrain, direction: Vec3, radiusM: number = LANDING_SITE.padRadiusM, gridM = 1.5) {
  const up = normal(direction), east = normal(cross(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up)), north = cross(up, east)
  const points: [number, number, number][] = [], n = Math.floor(radiusM / gridM)
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const x = i * gridM, y = j * gridM
    if (Math.hypot(x, y) <= radiusM) points.push([x, y, elevationM(add(scale(up, planetM), add(scale(east, x), scale(north, y))))])
  }
  // The grid is symmetric, so each axis fits on its own.
  const mean = points.reduce((sum, [, , h]) => sum + h, 0) / points.length
  const square = points.reduce((sum, [x]) => sum + x * x, 0)
  const a = points.reduce((sum, [x, , h]) => sum + x * h, 0) / square, b = points.reduce((sum, [, y, h]) => sum + y * h, 0) / square
  const bumpM = Math.max(...points.map(([x, y, h]) => Math.abs(h - mean - a * x - b * y)))
  return { slopeDeg: Math.atan(Math.hypot(a, b)) * 180 / Math.PI, bumpM }
}
