import { createHash } from 'node:crypto'
import { usualAft } from '../flight/meeting.ts'
import { planFlight, SCOUT_FLIGHT, type FlightPlan } from '../flight/scout-flight.ts'
import type { Hull, Turning } from '../flight/spin.ts'
import { cross, normal, rotateVector, scale, type Vec3 } from '../world/vector.ts'

/** Abandoned Scouts that circle the starting planet, at most one at a time (#1340). */
export const ORBITAL_WRECK = {
  /** Each of these periods brings at most one, as soon as none is there. */
  periodTicks: 14 * 86_400 * 60,
  /** How far its orbit is tilted against the one of the station, in degrees. */
  tiltDeg: [10, 30],
  /** How far it follows the station on its way around, in degrees. Both keep that distance, so they never come close. */
  behindDeg: [90, 270],
  /** How fast it tumbles, in degrees each second, about any axis. */
  turnDegPerS: [0.5, 2],
  items: { mineral: 30, biomass: 10 },
  /** One of these lies in it, too, in turn. */
  modules: ['module:temperature:t2', 'module:radiation:t2', 'module:poison:t2'],
} as const

export const wreckPeriod = (tick: bigint) => Number(tick / BigInt(ORBITAL_WRECK.periodTicks))

interface Circle {
  readonly positionM: Vec3
  readonly velocityMps: Vec3
}

/** Where the wreck of one period appears and how it moves. Every owner of the region finds the same. `beside` is the station at that time. */
export function orbitalWreck(period: number, beside: Circle, radiusM: number, muM3PerS2: number): Circle & Turning & { readonly plan: FlightPlan } {
  const digest = createHash('sha256').update('orbital-wreck:' + period).digest()
  const share = (index: number) => digest.readUInt32BE(index * 4) / 2 ** 32
  const between = ([from, to]: readonly [number, number], index: number) => (from + (to - from) * share(index)) * Math.PI / 180
  const direction = (index: number): Vec3 => {
    const z = 2 * share(index) - 1, angle = 2 * Math.PI * share(index + 1), across = Math.sqrt(1 - z * z)
    return [across * Math.cos(angle), across * Math.sin(angle), z]
  }
  const up = normal(beside.positionM), axis = normal(cross(beside.positionM, beside.velocityMps))
  const tilt = between(ORBITAL_WRECK.tiltDeg, 0), node = rotateVector(up, axis, 2 * Math.PI * share(1))
  const placed = (way: Vec3) => rotateVector(rotateVector(way, axis, -between(ORBITAL_WRECK.behindDeg, 2)), node, tilt)
  const out = normal(placed(up)), orbitM = radiusM + SCOUT_FLIGHT.orbitAltitudeM
  const hull: Hull = { heading: direction(3), aft: usualAft(direction(3)) }
  return { ...hull, spin: scale(direction(5), between(ORBITAL_WRECK.turnDegPerS, 7)), plan: planFlight(scale(out, radiusM)),
    positionM: scale(out, orbitM), velocityMps: scale(normal(cross(normal(placed(axis)), out)), Math.sqrt(muM3PerS2 / orbitM)) }
}
