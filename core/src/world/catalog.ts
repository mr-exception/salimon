import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openWorldBundle, openWorldRegistry, type DocumentSource, type WorldRegistry } from './registry'
import { openVesperMotionSource } from './vesper-motion-source'

export interface WorldPublicationReference {
  readonly revision: string
  readonly worldDigest: string
  readonly motionDigest: string
}

type WorldSource = Awaited<ReturnType<typeof openVesperMotionSource>>

export const starterWorldPublication: WorldPublicationReference = Object.freeze({
  revision: 'starter-zone-s000007-v4',
  worldDigest: '0f69b8fab7d66a1928a10d0411a9f87546745793dfcb4c341b9cfad8ce2e3115',
  motionDigest: '97ba920b80e38f9c216aff5c39c75c84a27f8b1e1aff7871cfd1f2efbb82f65a',
})

/** Earlier publications of the same zone. Terrain, motion, sites and outcrops never changed: version 2 added
 * sites and outcrops, and versions 3 and 4 only change what a new Scout is given.
 */
export const supersededStarterPublications: readonly WorldPublicationReference[] = Object.freeze([
  Object.freeze({
    revision: 'starter-zone-s000007-v1',
    worldDigest: '4787057d5ad190c7d9549dc6c36eccc8d5ff60fd54ec82c7bed54e03a75d3cb9',
    motionDigest: 'b6826e930e3fa310e4df035ea5d5c060e7b7d3eab06433fca865f7d6aada6524',
  }),
  Object.freeze({
    revision: 'starter-zone-s000007-v2',
    worldDigest: '8e5aca4f91b0f3724684b8839baac2c82b4e0be6a45db0d703369ebef33ae092',
    motionDigest: 'dd94c4330a5326febd94a0a6612349d042846e27a6e798f69490b30f727482df',
  }),
  Object.freeze({
    revision: 'starter-zone-s000007-v3',
    worldDigest: 'ba64c6471c8b7de7d25ccf8f54dfc477245e1ba66dcd19a6b649f4f253a0e2e5',
    motionDigest: 'baaacea45bd3e14a49f3ae651bd6341f190d83af16959e56dfd685314742bf7d',
  }),
])

/** The planet on which runs begin today. */
export const publishedWorlds: WorldRegistry = {
  version: 1,
  revision: 'starter-worlds-v1',
  bundles: [{
    bodyId: 'salimon-fiction:awakening.s000007.p00', starId: 'salimon-fiction:awakening.s000007.star', regionId: 'starter-s000007',
    world: { revision: starterWorldPublication.revision, file: 'starter-zone-s000007-v4.json', digest: starterWorldPublication.worldDigest },
    motion: { file: 'starter-zone-s000007-motion-v4.json', digest: starterWorldPublication.motionDigest },
    environment: { revision: 'starter-zone-s000007-environment-v1', file: 'starter-zone-s000007-environment-v1.json', digest: '6c60d7450bbb60d0fbcb4b2fd5e357f3996d20cef556f7cd75b618dd1e74ede1' },
    station: { revision: 'starter-zone-s000007-station-v1', file: 'starter-zone-s000007-station-v1.json', digest: '23e6a128128e504efbe457bfcf50e01e269a82872a7738e3c1ac23870332d2ee' },
  }],
}

/** The four approved starting planets. Core can read them, but it does not run them yet, so no run can begin on the three new ones. */
export const approvedWorlds: WorldRegistry = {
  version: 1,
  revision: 'starter-worlds-v2',
  bundles: [...publishedWorlds.bundles,
    { bodyId: 'salimon-fiction:awakening.s000006.p01', starId: 'salimon-fiction:awakening.s000006.star', regionId: 'starter-s000006-p01',
      world: { revision: 'starter-s000006-p01-world-v1', file: 'starter-s000006-p01-world-v1.json', digest: '82aabd3d0045356f3fddfc96532fdbfda240e7d0c38785dcffdce516267bb134' },
      motion: { file: 'starter-s000006-p01-motion-v1.json', digest: '09f014a10f6613adac932dcfd69478d8c1931702e1f29806129ae8f4b3c20d47' },
      environment: { revision: 'starter-s000006-p01-environment-v1', file: 'starter-s000006-p01-environment-v1.json', digest: '2ea82b681ff2eaf5cdc4956c3c673cc997671213d07538309fd3410020d3ffae' }, station: null },
    { bodyId: 'salimon-fiction:awakening.s000006.p00', starId: 'salimon-fiction:awakening.s000006.star', regionId: 'starter-s000006-p00',
      world: { revision: 'starter-s000006-p00-world-v1', file: 'starter-s000006-p00-world-v1.json', digest: '73c21d2bccf4f7ab1a6f35b3613d474c537465fd976cbce8a34665546ee49b2d' },
      motion: { file: 'starter-s000006-p00-motion-v1.json', digest: '9a484f3c87921a03411692e93871648a79fb76078747bdbf50ef7686098eadde' },
      environment: { revision: 'starter-s000006-p00-environment-v1', file: 'starter-s000006-p00-environment-v1.json', digest: 'd577dc1506a5c6949700d5f23aa9c2f360fa5af7dfa61895bef82075bdd96bcf' }, station: null },
    { bodyId: 'salimon-fiction:awakening.s000007.p01', starId: 'salimon-fiction:awakening.s000007.star', regionId: 'starter-s000007-p01',
      world: { revision: 'starter-s000007-p01-world-v1', file: 'starter-s000007-p01-world-v1.json', digest: 'c68583b7f7197471de7363b5fb57d19ef36c81c11ce0193a7bfafba3cee47f27' },
      motion: { file: 'starter-s000007-p01-motion-v1.json', digest: '1c6e12a2dbf154a44c4d1906034754a04a14013719d3083ba29e764da35ecdd7' },
      environment: { revision: 'starter-s000007-p01-environment-v1', file: 'starter-s000007-p01-environment-v1.json', digest: '84289f7606d81ee82bc0724c9b5600d0bdc1803ed81219a9c10f44d582243e1c' }, station: null },
  ],
}

async function loadWorld(starter: boolean) {
  const root = join(__dirname, 'publications')
  const [worldBytes, motionBytes] = await Promise.all([
    readFile(join(root, starter ? 'starter-zone-s000007-v4.json' : 'starting-world-v1.json'), 'utf8'),
    readFile(join(root, starter ? 'starter-zone-s000007-motion-v4.json' : 'starting-motion-v1.json'), 'utf8'),
  ])
  const source = await openVesperMotionSource(worldBytes, motionBytes, starter ? starterWorldPublication : undefined)
  const publication: WorldPublicationReference = {
    revision: source.worldRevision, worldDigest: source.worldDigest, motionDigest: source.motionDigest,
  }
  const catalog = {
    publication: () => ({ ...publication }),
    requireSource(reference: WorldPublicationReference): WorldSource {
      if (reference?.revision !== publication.revision || reference.worldDigest !== publication.worldDigest ||
          reference.motionDigest !== publication.motionDigest) throw Error('Canonical world publication mismatch')
      // The evaluator closes over verified data. Clone exposed metadata to keep callers from changing the catalog.
      return { ...source, referenceEpoch: { ...source.referenceEpoch }, axialSpinRadPerS: [...source.axialSpinRadPerS],
        arrival: { ...source.arrival, shipTangentXZMetres: [...source.arrival.shipTangentXZMetres],
          travelerTangentXZMetres: [...source.arrival.travelerTangentXZMetres] },
        terrain: { ...source.terrain, elevationBoundsM: [...source.terrain.elevationBoundsM] } }
    },
  }
  return catalog
}

/** Load the immutable world selected for this owner. The archived Vesper reader is the default. */
export async function openWorldCatalog(requested?: WorldPublicationReference) {
  const catalog = await loadWorld(requested?.revision === starterWorldPublication.revision)
  if (requested) catalog.requireSource(requested)
  return catalog
}

/** The first published planet. It has a station. */
export async function openStarterCatalog() {
  const opened = await openWorldBundle(publishedWorlds.bundles[0]!)
  return { ...opened, station: opened.station! }
}

/** What is published about a body, in the units that the names say. Null is what its publication does not have or what its type cannot have. */
export interface CelestialBody {
  readonly id: string
  readonly type: 'star' | 'planet' | 'station'
  readonly parentId: string | null
  /** The publication that it comes from. */
  readonly revision: string
  readonly massKg: number | null
  readonly radiusM: number | null
  /** At the reference epoch it is at `phaseRadians` from the first axis towards the second one, around the centre of its parent. */
  readonly orbit: { readonly radiusM: number; readonly periodS: number; readonly eccentricity: number; readonly phaseRadians: number; readonly axes: readonly (readonly number[])[]
    readonly epoch: { readonly day: number; readonly nanos: number; readonly scale: 'tt' } } | null
  readonly spinRadPerS: number | null
  readonly surfacePressurePa: number | null
  /** The nearest and farthest possible distance. The place of the star itself is not published. */
  readonly earthDistanceLy: readonly [number, number] | null
  readonly climate: { readonly equatorC: number; readonly poleC: number; readonly radiation: number; readonly toxicity: number } | null
  readonly outcrops: number | null
  readonly landingSites: number | null
  readonly ports: readonly string[] | null
}
export interface PublishedDocument { readonly revision: string; readonly kind: 'world' | 'motion' | 'environment' | 'station'; readonly digest: string; readonly status: 'current' | 'superseded' }

/** Where new runs can begin. Only Core itself needs the IDs of the sites. */
export interface StartingPlanet { readonly id: string; readonly parentId: string; readonly revision: string; readonly regionId: string; readonly siteIds: readonly string[] }

/** Every body and document of a registry, each checked against its pinned digest. */
export async function openCelestialCatalog(registry = publishedWorlds, root?: DocumentSource): Promise<{ readonly bodies: readonly CelestialBody[]; readonly documents: readonly PublishedDocument[]; readonly startingPlanets: readonly StartingPlanet[] }> {
  const { worlds } = await openWorldRegistry(registry, root)
  const none = { orbit: null, spinRadPerS: null, surfacePressurePa: null, earthDistanceLy: null, climate: null, outcrops: null, landingSites: null, ports: null }
  const superseded = supersededStarterPublications.flatMap(({ revision, worldDigest, motionDigest }): PublishedDocument[] =>
    [{ revision, kind: 'world', digest: worldDigest, status: 'superseded' }, { revision, kind: 'motion', digest: motionDigest, status: 'superseded' }])
  const stars = new Map<string, CelestialBody>()
  const bodies = worlds.flatMap(({ bundle, source, world, motion, environmentPublication, station, stationPublication }): CelestialBody[] => {
    const { bodyId, starId } = bundle, epoch = source.referenceEpoch, revision = source.worldRevision
    const { equatorC, poleC, radiation, toxicity } = environmentPublication.outside
    // Planets of one star name the same star.
    const star: CelestialBody = { ...none, id: starId, type: 'star', parentId: null, revision, massKg: motion.star_mass_kg, radiusM: motion.star_radius_meters, earthDistanceLy: world.starter.earthDistanceLy }
    const before = stars.get(starId)
    if (before && (before.massKg !== star.massKg || before.radiusM !== star.radiusM)) throw Error('Publications disagree about a star')
    stars.set(starId, before ?? star)
    return [
      ...before ? [] : [star],
      { ...none, id: bodyId, type: 'planet', parentId: starId, revision, massKg: motion.planet_mass_kg, radiusM: source.terrain.radiusM,
        orbit: { radiusM: motion.semi_major_axis_meters, periodS: motion.period_seconds, eccentricity: motion.eccentricity, phaseRadians: motion.phase_radians, axes: motion.axes.slice(0, 2), epoch },
        spinRadPerS: Math.hypot(...source.axialSpinRadPerS), surfacePressurePa: source.surfacePressurePa, climate: { equatorC, poleC, radiation, toxicity },
        outcrops: world.resources.outcrops.length, landingSites: world.starter.sites.length },
      ...station && stationPublication ? [{ ...none, id: station.id, type: 'station' as const, parentId: bodyId, revision: stationPublication.revision, massKg: null, radiusM: null,
        orbit: { radiusM: station.orbitM, periodS: station.periodS, eccentricity: 0, phaseRadians: stationPublication.orbit.phaseRadians, axes: [stationPublication.orbit.up, stationPublication.orbit.along], epoch },
        spinRadPerS: stationPublication.spin.degreesPerS * Math.PI / 180, ports: station.ports.map(({ id }) => id) }] : [],
    ]
  })
  return {
    bodies,
    documents: worlds.flatMap(({ bundle: { world, motion, environment, station } }): PublishedDocument[] => [
      { revision: world.revision, kind: 'world', digest: world.digest, status: 'current' }, { revision: world.revision, kind: 'motion', digest: motion.digest, status: 'current' },
      ...world.revision === starterWorldPublication.revision ? superseded : [],
      { revision: environment.revision, kind: 'environment', digest: environment.digest, status: 'current' },
      ...station ? [{ revision: station.revision, kind: 'station' as const, digest: station.digest, status: 'current' as const }] : []]),
    startingPlanets: worlds.map(({ bundle: { bodyId, starId, regionId, world }, sites }) => ({ id: bodyId, parentId: starId, revision: world.revision, regionId, siteIds: sites.map(({ id }) => id) })),
  }
}
