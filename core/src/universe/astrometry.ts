import type { Vec3 } from '../world/vector'
import { PARSEC_M, SUN, galacticPosition, translated, type GalacticPosition } from './coordinates'
import { REFERENCE_EPOCH, type Epoch } from './records'

/** Axes of the galactic coordinates of 1958 in the ICRS, as the Hipparcos catalogue defines them: the centre, the rotation, the north pole. */
const galacticAxes: readonly [Vec3, Vec3, Vec3] = [
  [-0.0548755604162154, -0.8734370902348850, -0.4838350155487132],
  [0.4941094278755837, -0.4448296299600112, 0.7469822444972189],
  [-0.8676661490190047, -0.1980763734312015, 0.4559837761750669]]
/** Turn a direction or way of the ICRS into the frame of the catalog, whose first two axes point away from the centre and against the rotation. */
export const galactocentric = ([x, y, z]: Vec3): Vec3 => {
  const [toCentre, along, north] = galacticAxes.map(([a, b, c]) => a * x + b * y + c * z) as unknown as Vec3
  return [-toCentre, -along, north]
}

/** How the Sun goes around the centre. Authored from published estimates (Schönrich et al. 2010 and the proper motion of Sgr A* at 8.2 kpc). It is a model and no measurement of this game. */
export const SOLAR_MOTION = { id: 'solar-motion-v1', velocityMps: [-11_100, -248_000, 7_250] as Vec3 } as const

export const YEAR_S = 365.25 * 86_400
export const MAS_RAD = Math.PI / 180 / 3_600_000

/** The day of a Julian date in terrestrial time. */
export function epochOfJulianDay(julianDay: number): Epoch {
  const days = julianDay - 2_440_587.5, day = Math.floor(days)
  return { day, nanos: Math.round((days - day) * 86_400_000) * 1_000_000, scale: 'tt' }
}
export const secondsBetween = (to: Epoch, from: Epoch) => (to.day - from.day) * 86_400 + (to.nanos - from.nanos) / 1e9
/** Barycentric coordinate time runs ahead of terrestrial time by 1.55e-8 since 1977 (IAU 1991, 2006). Periodic terms below 2 ms are left out. */
export const julianDayTtFromTcb = (tcb: number) => tcb - 1.550519768e-8 * (tcb - 2_443_144.5003725)

export interface Astrometry {
  readonly raDeg: number
  readonly decDeg: number
  readonly distanceM: number
  /** Motion on the sky, the first one already times the cosine of the declination. */
  readonly pmRaMasPerYr: number | null
  readonly pmDecMasPerYr: number | null
  readonly radialVelocityMps: number | null
  readonly epoch: Epoch
}

/** Where a star is at the reference epoch of the catalog, and how it moves if all three directions were measured.
 * Without a radial velocity the place only follows the motion on the sky, and the velocity stays unknown. */
export function placeStar({ raDeg, decDeg, distanceM, pmRaMasPerYr, pmDecMasPerYr, radialVelocityMps, epoch }: Astrometry): { readonly position: GalacticPosition; readonly velocityMps: Vec3 | null } {
  const [ra, dec] = [raDeg * Math.PI / 180, decDeg * Math.PI / 180], [sinRa, cosRa, sinDec, cosDec] = [Math.sin(ra), Math.cos(ra), Math.sin(dec), Math.cos(dec)]
  const away: Vec3 = [cosDec * cosRa, cosDec * sinRa, sinDec], east: Vec3 = [-sinRa, cosRa, 0], north: Vec3 = [-sinDec * cosRa, -sinDec * sinRa, cosDec]
  const across = (mas: number | null) => (mas ?? 0) * MAS_RAD / YEAR_S * distanceM, a = across(pmRaMasPerYr), b = across(pmDecMasPerYr), c = radialVelocityMps ?? 0
  const relative = galactocentric([0, 1, 2].map(axis => east[axis]! * a + north[axis]! * b + away[axis]! * c) as unknown as Vec3)
  const seconds = secondsBetween(REFERENCE_EPOCH, epoch), from = galactocentric(away.map(value => value * distanceM) as unknown as Vec3)
  const position = translated(SUN, from.map((value, axis) => value + relative[axis]! * seconds) as unknown as Vec3)
  const known = pmRaMasPerYr !== null && pmDecMasPerYr !== null && radialVelocityMps !== null
  return { position: galacticPosition(position.cell, position.offsetM), velocityMps: known ? relative.map((value, axis) => value + SOLAR_MOTION.velocityMps[axis]!) as unknown as Vec3 : null }
}
export const distanceFromParallax = (mas: number) => 1000 / mas * PARSEC_M
