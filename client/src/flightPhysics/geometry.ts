export type Vec3 = readonly [number, number, number]

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: Vec3, factor: number): Vec3 => [a[0] * factor, a[1] * factor, a[2] * factor]
export const length = (a: Vec3) => Math.hypot(...a)
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

export function finiteVector(value: Vec3): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 || ![value[0], value[1], value[2]].every(Number.isFinite)) {
    throw new RangeError('Invalid or nonfinite flight vector')
  }
  return value
}

export interface TerrainPatch {
  readonly id: string
  /** Counterclockwise roof vertices in body-local XY, with height along +Z. */
  readonly roofM: readonly [Vec3, Vec3, Vec3]
  readonly baseZM: number
}

interface Plane { normal: Vec3; origin: Vec3 }
export function terrainPlanes(patch: TerrainPatch): readonly Plane[] {
  if (!Array.isArray(patch.roofM) || patch.roofM.length !== 3 || !Number.isFinite(patch.baseZM)) {
    throw new RangeError('Invalid flight terrain')
  }
  const [a, b, c] = patch.roofM.map(finiteVector) as [Vec3, Vec3, Vec3]
  const roof = cross(subtract(b, a), subtract(c, a))
  if (!Number.isFinite(length(roof)) || roof[2] <= 0 ||
      patch.roofM.some(vertex => vertex[2] <= patch.baseZM)) throw new RangeError('Invalid flight terrain')
  const side = (from: Vec3, to: Vec3): Plane => {
    const edge = subtract(to, from)
    const outward: Vec3 = [edge[1], -edge[0], 0]
    return { origin: from, normal: scale(outward, 1 / length(outward)) }
  }
  return [
    { origin: a, normal: scale(roof, 1 / length(roof)) },
    { origin: [0, 0, patch.baseZM], normal: [0, 0, -1] },
    side(a, b), side(b, c), side(c, a),
  ]
}

/** Earliest closed-solid entry along a point's segment, including tangencies. */
export function clipTerrain(start: Vec3, end: Vec3, planes: readonly Plane[]): number | null {
  let enter = 0, leave = 1
  for (const { normal, origin } of planes) {
    const a = dot(normal, subtract(start, origin)), b = dot(normal, subtract(end, origin))
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw new RangeError('Nonfinite terrain sweep')
    if (a > 0 && b > 0) return null
    if (a > 0 || b > 0) {
      // Scale the two distances before dividing to avoid overflowing a - b.
      const largest = Math.max(Math.abs(a), Math.abs(b))
      const fraction = (a / largest) / (a / largest - b / largest)
      if (a > 0) enter = Math.max(enter, fraction)
      else leave = Math.min(leave, fraction)
      if (enter > leave) return null
    }
  }
  return enter
}

export function clipSphere(start: Vec3, end: Vec3, radius: number): number | null {
  if (length(start) <= radius) return 0
  const delta = finiteVector(subtract(end, start))
  const distance = length(delta)
  if (!Number.isFinite(distance)) throw new RangeError('Nonfinite body sweep')
  if (distance === 0) return null
  const direction = scale(delta, 1 / distance)
  const towards = -dot(start, direction)
  if (towards <= 0) return null
  const perpendicular = length(cross(start, direction))
  if (!Number.isFinite(towards) || !Number.isFinite(perpendicular)) throw new RangeError('Nonfinite body sweep')
  if (perpendicular > radius) return null
  const ratio = perpendicular / radius
  const entry = towards - radius * Math.sqrt((1 - ratio) * (1 + ratio))
  return entry <= distance ? Math.max(0, entry / distance) : null
}
