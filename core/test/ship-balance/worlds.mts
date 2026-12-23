import { readFileSync } from 'node:fs'
import { createFlightKernel } from '../../src/flight/kernel.ts'
import { openVesperFlightKernel } from '../../src/flight/vesper-flight-kernel.ts'

const G = 6.67430e-11

/** Rocky planets of the archived U10 cohort (`awakening-candidates-v1`) that pass its 2-12 m/s2 and
 * 2,000-9,000 km starting-planet assessment. Radius in metres, surface gravity in m/s2. */
const cohort: readonly (readonly [string, number, number])[] = [
  ['s000004.p00', 2_003_000, 2.77], ['s000005.p00', 3_343_000, 3.68], ['s000000.p01', 2_437_000, 3.92],
  ['s000000.p00', 2_985_359, 4.22], ['s000006.p01', 3_846_000, 4.27], ['s000006.p00', 4_280_000, 4.48],
  ['s000001.p01', 3_045_000, 5.19], ['s000007.p01', 4_332_000, 6.06], ['s000002.p01', 6_300_000, 7.37],
  ['s000005.p01', 7_852_000, 7.74], ['s000004.p01', 5_169_000, 9.39], ['s000002.p00', 5_202_000, 9.68],
  ['s000003.p01', 5_167_000, 9.72], ['s000003.p00', 7_059_000, 11.14],
]

export interface World {
  readonly id: string
  readonly radiusM: number
  readonly gravityMps2: number
  readonly mu: number
  readonly kernel: Pick<ReturnType<typeof createFlightKernel>, 'gravity' | 'step'>
  readonly frameId: string
}

/** Airless, non-rotating sphere in its own free-falling frame. */
function sphere(id: string, radiusM: number, gravityMps2: number): World {
  const mu = gravityMps2 * radiusM ** 2, frameId = 'planet-centred'
  const reference = { id, revision: 1, frameId }
  const kernel = createFlightKernel({ ...reference, schemaVersion: 1, originEpochS: 0, validFromS: 0, validThroughS: 1e6,
    bodies: [{ id: 'planet', muM3PerS2: mu, radiusM, centerAtEpochM: [0, 0, 0], velocityMps: [0, 0, 0], terrain: [] }],
  }, { ...reference, bodyIds: ['planet'] })
  return { id, radiusM, gravityMps2, mu, kernel, frameId }
}

export const cohortWorlds = cohort.map(world => sphere(...world))

/** The live starting planet, with its published terrain, orbit and star. */
export async function openStarterWorld(): Promise<World> {
  const read = (name: string) => readFileSync(new URL(`../../src/world/publications/${name}`, import.meta.url), 'utf8')
  const motion = read('starter-zone-s000007-motion-v2.json')
  const kernel = await openVesperFlightKernel(read('starter-zone-s000007-v2.json'), motion, {
    worldDigest: '8e5aca4f91b0f3724684b8839baac2c82b4e0be6a45db0d703369ebef33ae092',
    motionDigest: 'dd94c4330a5326febd94a0a6612349d042846e27a6e798f69490b30f727482df',
  })
  const published = JSON.parse(motion) as { planet_mass_kg: number; planet_radius_meters: number }
  const radiusM = published.planet_radius_meters, mu = G * published.planet_mass_kg
  return { id: 'starter-s000007.p00', radiusM, gravityMps2: mu / radiusM ** 2, mu, kernel, frameId: kernel.frameId }
}
