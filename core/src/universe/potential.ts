import { add, scale, type Vec3 } from '../world/vector'
import { CELL_M, PARSEC_M, type GalacticPosition } from './coordinates'

/** The pull of the Milky Way after Irrgang et al. (2013), A&A 549, A137, model I: a Plummer bulge, a disc of Miyamoto and Nagai and a dark halo.
 * It adds the black hole in the centre with the mass of the GRAVITY collaboration (2019). */
export const potentialModel = { id: 'irrgang-2013-i-v1', bulge: [409, 0.23], disc: [2856, 4.22, 0.292], halo: [1018, 2.562, 200], blackHole: [0.18] } as const
/** The masses of the paper are in units of 1e5 pc (km/s)^2 / G, which is 2.325e7 solar masses. */
const unit = 1e5 * PARSEC_M * 1e6, KPC = 1000 * PARSEC_M
const [bulgeGm, bulgeM] = [potentialModel.bulge[0] * unit, potentialModel.bulge[1] * KPC], [discGm, discM, thickM] = [potentialModel.disc[0] * unit, potentialModel.disc[1] * KPC, potentialModel.disc[2] * KPC]
const [haloGm, haloM, haloEndM] = [potentialModel.halo[0] * unit, potentialModel.halo[1] * KPC, potentialModel.halo[2] * KPC], holeGm = potentialModel.blackHole[0] * unit
/** Nearer to the black hole than this, stars move by it and by each other, which this model does not follow. */
export const innermostM = 5 * PARSEC_M

/** Acceleration in m/s² at a place in metres from the centre. */
export function galacticPull([x, y, z]: Vec3): Vec3 {
  const flat2 = x * x + y * y, r2 = flat2 + z * z, r = Math.sqrt(r2)
  if (!(r >= innermostM && r < haloEndM)) throw RangeError('The galaxy model does not hold here')
  const cube = (value: number) => value * value * value, height = Math.sqrt(z * z + thickM * thickM), flat = discGm / cube(Math.sqrt(flat2 + (discM + height) * (discM + height))), at = r / haloM
  // Everything round pulls towards the centre. The disc also pulls towards its plane.
  const round = bulgeGm / cube(Math.sqrt(r2 + bulgeM * bulgeM)) + haloGm * at * at / (1 + at) / (r2 * r) + holeGm / (r2 * r)
  return [-x * (round + flat), -y * (round + flat), -z * (round + flat * (discM + height) / height)]
}
export const metresFromCentre = ({ cell, offsetM }: GalacticPosition): Vec3 => [cell[0] * CELL_M + offsetM[0], cell[1] * CELL_M + offsetM[1], cell[2] * CELL_M + offsetM[2]]

/** The speed of a circle in the plane of the galaxy through this place, which the stars of a neighbourhood share on average. It turns clockwise seen from the north pole. */
export function localCircle(place: Vec3): Vec3 {
  const [x, y] = place, radius = Math.hypot(x, y), [ax, ay] = galacticPull([x, y, 0]), speed = Math.sqrt(Math.hypot(ax, ay) * radius)
  return add(scale([1, 0, 0], y / radius * speed), scale([0, 1, 0], -x / radius * speed))
}
