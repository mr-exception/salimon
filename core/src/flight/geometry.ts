export type Vec3 = readonly [number, number, number]

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: Vec3, factor: number): Vec3 => [a[0] * factor, a[1] * factor, a[2] * factor]
export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2])
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

export function finiteVector(value: Vec3): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 ||
      !Number.isFinite(value[0]) || !Number.isFinite(value[1]) || !Number.isFinite(value[2])) {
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

const roundoff = 16 * Number.EPSILON

function crossing(valueAt: (u: number) => number, low: number, high: number, lowValue: number): number {
  const lowNegative = lowValue < 0
  for (let iteration = 0; iteration < 128; iteration++) {
    const mid = (low + high) / 2
    if (mid === low || mid === high) break
    const value = valueAt(mid)
    if (value === 0) return mid
    if ((value < 0) === lowNegative) low = mid
    else high = mid
  }
  return (low + high) / 2
}

function signCrossings(valueAt: (u: number) => number, extrema: readonly number[]): number[] {
  const cuts = [0, ...extrema.filter(u => u > 0 && u < 1), 1]
  const hits: number[] = []
  let low = 0, lowValue = valueAt(0)
  for (const high of cuts.slice(1)) {
    const highValue = valueAt(high)
    if (lowValue === 0) hits.push(low)
    if (lowValue !== 0 && highValue !== 0 && (lowValue < 0) !== (highValue < 0)) {
      hits.push(crossing(valueAt, low, high, lowValue))
    }
    low = high
    lowValue = highValue
  }
  if (lowValue === 0) hits.push(1)
  return hits
}

function roots(coefficients: number[]): number[] {
  while (coefficients.length > 1 && coefficients.at(-1) === 0) coefficients.pop()
  if (coefficients.length === 1) return []
  const magnitude = Math.max(...coefficients.map(Math.abs))
  if (!Number.isFinite(magnitude)) throw new RangeError('Nonfinite curved sweep')
  const polynomial = coefficients.map(value => value / magnitude)
  const extrema = roots(polynomial.slice(1).map((value, index) => value * (index + 1)))
  return signCrossings(u => evaluate(polynomial, u), extrema)
}

function pathAt(start: Vec3, linear: Vec3, quadratic: Vec3, u: number): Vec3 {
  return finiteVector(add(start, scale(add(linear, scale(quadratic, u)), u)))
}

export function curvedSphere(start: Vec3, linear: Vec3, quadratic: Vec3, radius: number): number | null {
  const initialGap = length(start) - radius
  if (initialGap <= 0) return 0
  const extent = Math.max(...start.map(Math.abs), ...linear.map(Math.abs), ...quadratic.map(Math.abs))
  const unit = (vector: Vec3): Vec3 => [vector[0] / extent, vector[1] / extent, vector[2] / extent]
  const a = unit(start), b = unit(linear), c = unit(quadratic)
  // Use the polynomial only for extrema. Evaluate clearance from the
  // actual point so a long sweep cannot erase a positive initial gap.
  const extrema = roots([dot(a, b), dot(b, b) + 2 * dot(a, c), 3 * dot(b, c), 2 * dot(c, c)])
  const gap = (u: number) => length(pathAt(start, linear, quadratic, u)) - radius
  let low = 0, lowGap = initialGap
  for (const high of [...extrema.filter(u => u > 0 && u < 1), 1]) {
    const highGap = gap(high)
    if (Math.abs(highGap) <= roundoff * radius) return high
    if (highGap < 0) return crossing(gap, low, high, lowGap)
    low = high
    lowGap = highGap
  }
  return null
}

export function curvedTerrain(start: Vec3, linear: Vec3, quadratic: Vec3, planes: readonly Plane[]): number | null {
  const faces = planes.map(({ normal, origin }) => {
    const offset = finiteVector(subtract(start, origin))
    const velocity = dot(normal, linear), acceleration = dot(normal, quadratic)
    if (![velocity, acceleration].every(Number.isFinite)) throw new RangeError('Nonfinite curved sweep')
    const extremum = -0.5 * velocity / acceleration
    const pointAt = (u: number) => pathAt(offset, linear, quadratic, u)
    const distanceAt = (u: number) => {
      const distance = dot(normal, pointAt(u))
      if (!Number.isFinite(distance)) throw new RangeError('Nonfinite curved sweep')
      return distance
    }
    const slackAt = (u: number) => {
      // Bound rounding from the evaluated path terms, rather than the
      // distance this plane would see at the end of the entire sweep.
      const localScale = normal.reduce((sum, component, axis) => sum + Math.abs(component) *
        (Math.abs(offset[axis]!) + Math.abs(linear[axis]! * u) + Math.abs(quadratic[axis]! * u * u)), 0)
      if (!Number.isFinite(localScale)) throw new RangeError('Nonfinite curved sweep')
      return roundoff * localScale
    }
    const extrema = extremum > 0 && extremum < 1 ? [extremum] : []
    const candidates = signCrossings(distanceAt, extrema)
    for (const u of [...extrema, 1]) {
      if (Math.abs(distanceAt(u)) <= slackAt(u)) candidates.push(u)
    }
    return { candidates, distanceAt, slackAt }
  })
  if (faces.every(face => face.distanceAt(0) <= 0)) return 0
  const candidates = faces.flatMap(face => face.candidates).filter(u => u > 0).sort((a, b) => a - b)
  return candidates.find(u => faces.every(face => face.distanceAt(u) <= face.slackAt(u))) ?? null
}
