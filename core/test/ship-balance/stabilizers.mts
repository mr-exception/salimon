import { decode, number } from '../../src/crafting/exact.ts'
import type { Turning } from '../../src/flight/spin.ts'
import type { PowerLedger } from '../../src/power/powerLedger.ts'
import { SCOUT_MOUNTS, stabilize, STABILIZER, type StabilizerProgram, type UnitCondition } from '../../src/stabilization/scout-units.ts'
import { cross, length, normal, rotateVector, scale, type Vec3 } from '../../src/world/vector.ts'

const RAD = Math.PI / 180

export interface Stabilized {
  readonly settled: boolean
  readonly minutes: number
  readonly energyJ: number
  /** Points worn off the most used unit. */
  readonly worstWear: number
  readonly left: number
  readonly hull: Turning
}

/** Run one program on a Scout that turns about `axis` until it settles. `like` is the direction of the ship that sent the units. */
export function runStabilizers({ program, degreesPerS, axis = [0, 0, 1], count = 1, massKg = 100_000, delivered = 1, tiltDeg = 0, chargeJ = 1e9, limitS = 3600, turn }: {
  program: StabilizerProgram; degreesPerS: number; axis?: Vec3; count?: number; massKg?: number; delivered?: number; tiltDeg?: number; chargeJ?: number; limitS?: number; turn?: Vec3
}): Stabilized {
  const heading: Vec3 = [0, 0, 1], aft: Vec3 = [0, 1, 0]
  let hull: Turning = { heading, aft, spin: scale(normal(axis), degreesPerS * RAD) }
  let units: readonly UnitCondition[] = Object.keys(SCOUT_MOUNTS).slice(0, count).map((mount, index) => ({ id: `gear:0:unit-${index}`, mount, remaining: `${STABILIZER.points}/1` }))
  const full: PowerLedger = { version: 1, revision: 0, capacityQ: chargeJ * 60, safetyTargetQ: 0, freeQ: chargeJ * 60, safetyQ: 0, reservations: [] }
  let power = full, ticks = 0, settled = false
  const about = normal(cross([1, 2, 3], heading)), like = { heading: rotateVector(heading, about, tiltDeg * RAD), aft: rotateVector(aft, about, tiltDeg * RAD) }
  while (!settled && ticks < limitS * 60) {
    const next = stabilize({ hull, massKg, units, program, like, ...(turn && { turn }), power, tick: String(++ticks), delivered })
    ;({ hull, units, power } = next)
    if (next.status === 'interrupted') break
    settled = next.status === 'settled'
  }
  return { settled, minutes: ticks / 3600, energyJ: (full.freeQ - power.freeQ) / 60, left: length(hull.spin), hull,
    worstWear: Math.max(...units.map(({ remaining }) => STABILIZER.points - number(decode(remaining)))) }
}
