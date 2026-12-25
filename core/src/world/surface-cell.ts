import type { Vec3 } from './vector.ts'

export const SURFACE_SHELL_MARGIN_M = 5

/** Shared surface:v1 ratio grid. Axis ties are X, then Y, then Z. */
export function surfaceCell(radial: Vec3, radius: number) {
  const axis = [0, 1, 2].reduce((a, b) => Math.abs(radial[b]!) > Math.abs(radial[a]!) ? b : a)
  const sign = radial[axis]! < 0 ? -1 : 1
  const steps = Math.ceil(radius / 64)
  const i = Math.round(radial[(axis + 1) % 3]! / Math.abs(radial[axis]!) * steps)
  const j = Math.round(radial[(axis + 2) % 3]! / Math.abs(radial[axis]!) * steps)
  return { axis, sign, i, j, steps }
}

export function surfaceCellId(bodyId: string, { axis, sign, i, j }: ReturnType<typeof surfaceCell>) {
  return `site:surface:v1:${bodyId}:${axis}:${sign}:${i}:${j}`
}

export interface AuthoredSurfaceInset {
  readonly siteId: string
  readonly bounds: readonly [number, number]
}

export function isAuthoredInset(radial: Vec3, inset: AuthoredSurfaceInset): boolean {
  return radial[1] > 0 && Math.abs(radial[0]) <= inset.bounds[0] && Math.abs(radial[2]) <= inset.bounds[1]
}
