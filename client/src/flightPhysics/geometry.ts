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

// The path is start + linear*u + quadratic*u² for u in [0, 1].
// Derivative roots partition each polynomial into monotone intervals, so
// a hit between samples (including a reversal) cannot hide behind equal signs
// at the ends of the whole step.
function evaluate(coefficients: readonly number[], u: number): number {
  return coefficients.reduceRight((value, coefficient) => value * u + coefficient, 0)
}

const rootResolution = 2 ** -48
const roundoff = (coefficients: readonly number[]) =>
  16 * Number.EPSILON * coefficients.reduce((sum, value) => sum + Math.abs(value), 0)

function roots(coefficients: number[]): number[] {
  while (coefficients.length > 1 && coefficients.at(-1) === 0) coefficients.pop()
  if (coefficients.length === 1) return []
  const magnitude = Math.max(...coefficients.map(Math.abs))
  if (!Number.isFinite(magnitude)) throw new RangeError('Nonfinite curved sweep')
  const polynomial = coefficients.map(value => value / magnitude)
  const extrema = roots(polynomial.slice(1).map((value, index) => value * (index + 1)))
  const cuts = [0, ...extrema.filter(u => u > 0 && u < 1), 1]
  const hits = cuts.filter(u => Math.abs(evaluate(polynomial, u)) <= roundoff(polynomial))
  for (let index = 1; index < cuts.length; index++) {
    let low = cuts[index - 1]!, high = cuts[index]!
    const lowNegative = evaluate(polynomial, low) < 0
    if (lowNegative === (evaluate(polynomial, high) < 0)) continue
    while (high - low > rootResolution) {
      const mid = (low + high) / 2
      if ((evaluate(polynomial, mid) < 0) === lowNegative) low = mid
      else high = mid
    }
    hits.push((low + high) / 2)
  }
  return hits.sort((a, b) => a - b)
}

export function curvedSphere(start: Vec3, linear: Vec3, quadratic: Vec3, radius: number): number | null {
  if (length(start) <= radius) return 0
  const extent = Math.max(radius, ...start.map(Math.abs), ...linear.map(Math.abs), ...quadratic.map(Math.abs))
  const unit = (vector: Vec3): Vec3 => [vector[0] / extent, vector[1] / extent, vector[2] / extent]
  const a = unit(start), b = unit(linear), c = unit(quadratic)
  return roots([dot(a, a) - (radius / extent) ** 2, 2 * dot(a, b),
    dot(b, b) + 2 * dot(a, c), 2 * dot(b, c), dot(c, c)])[0] ?? null
}

export function curvedTerrain(start: Vec3, linear: Vec3, quadratic: Vec3, planes: readonly Plane[]): number | null {
  const constraints = planes.map(({ normal, origin }) => {
    const coefficients = [dot(normal, subtract(start, origin)), dot(normal, linear), dot(normal, quadratic)]
    const magnitude = Math.max(...coefficients.map(Math.abs))
    if (!Number.isFinite(magnitude)) throw new RangeError('Nonfinite curved sweep')
    return magnitude === 0 ? coefficients : coefficients.map(value => value / magnitude)
  })
  const candidates = [0, ...constraints.flatMap(coefficients => roots([...coefficients]))].sort((a, b) => a - b)
  return candidates.find(u => constraints.every(coefficients =>
    evaluate(coefficients, u) <= roundoff(coefficients) + rootResolution * (Math.abs(coefficients[1]!) + 2 * Math.abs(coefficients[2]!)))) ?? null
}
