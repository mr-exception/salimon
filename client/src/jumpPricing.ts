import { add, cmp, decimal, div, mul, number, ratio, sub, ZERO, type Exact } from './exact.ts'

export const LIGHT_SPEED_MPS = 299_792_458
export const LIGHT_YEAR_SECONDS = 31_557_600
export const BASE_JUMP_PERCENT = 20

export interface JumpPriceInput {
  readonly massKg: number
  readonly speedMps: number
  readonly percent: number
  readonly lightSeconds: number | Exact
  readonly impulsePerJoule: number
}

/** Charge in whole power-ledger quanta, rounding up once at the final debit. */
export function quoteJump(input: JumpPriceInput) {
  const { massKg, speedMps, percent, impulsePerJoule } = input
  const distance = typeof input.lightSeconds === 'number' ? decimal(input.lightSeconds) : input.lightSeconds
  if (![massKg, speedMps, percent, impulsePerJoule].every(Number.isFinite) || massKg <= 0 || speedMps < 0 ||
      speedMps >= LIGHT_SPEED_MPS || percent <= 0 || percent > BASE_JUMP_PERCENT || impulsePerJoule <= 0 ||
      distance[1] <= 0n || cmp(distance, ZERO) <= 0) throw RangeError('Invalid jump distance, mass, speed, or drive rating')
  const metres = mul(distance, ratio(BigInt(LIGHT_SPEED_MPS)))
  const gap = sub(ratio(BigInt(LIGHT_SPEED_MPS)), decimal(speedMps))
  const virtualDelta = mul(div(decimal(percent), ratio(100n)), gap)
  const joules = div(mul(mul(decimal(massKg), virtualDelta), distance), decimal(impulsePerJoule))
  const [n, d] = mul(joules, ratio(60n))
  if (!Number.isFinite(number(metres)) || !Number.isFinite(number(joules))) throw RangeError('Jump quote exceeds numeric range')
  return { distanceMetres: number(metres), joules, chargeQ: (n + d - 1n) / d }
}

export const DISTANCE_UNITS = {
  years: LIGHT_YEAR_SECONDS, months: LIGHT_YEAR_SECONDS / 12, days: 86_400, hours: 3_600, minutes: 60, seconds: 1,
} as const
export type DistanceFields = Readonly<Record<keyof typeof DISTANCE_UNITS, number>>

export function jumpDistance(fields: DistanceFields): Exact {
  return (Object.keys(DISTANCE_UNITS) as (keyof DistanceFields)[]).reduce((total, key) => {
    const value = fields[key]
    if (!Number.isFinite(value) || value < 0) throw RangeError(`Invalid ${key} distance`)
    return add(total, mul(decimal(value), ratio(BigInt(DISTANCE_UNITS[key]))))
  }, ZERO)
}
