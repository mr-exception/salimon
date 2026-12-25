import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openVesperFlightKernel } from '../flight/vesper-flight-kernel'
import { openEnvironment, type EnvironmentPublication } from './environment'
import { openStation, type StationPublication } from './station'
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
  return { catalog, worldBytes, motionBytes }
}

/** Load the immutable world selected for this owner. The archived Vesper reader is the default. */
export async function openWorldCatalog(requested?: WorldPublicationReference) {
  const { catalog } = await loadWorld(requested?.revision === starterWorldPublication.revision)
  if (requested) catalog.requireSource(requested)
  return catalog
}

/** The approved conditions on the starting planet. They supplement its world publication, which stays as it is. */
const environmentDigest = '6c60d7450bbb60d0fbcb4b2fd5e357f3996d20cef556f7cd75b618dd1e74ede1'

async function loadEnvironment({ arrival, terrain }: WorldSource) {
  const bytes = await readFile(join(__dirname, 'publications', 'starter-zone-s000007-environment-v1.json'), 'utf8')
  const publication = JSON.parse(bytes) as EnvironmentPublication
  if (createHash('sha256').update(bytes).digest('hex') !== environmentDigest || publication.bodyId !== arrival.bodyId) {
    throw Error('Unverified environmental publication')
  }
  return openEnvironment(publication, terrain.radiusM)
}

/** The approved first station of the zone. It supplements the world publication, too. */
const stationDigest = '23e6a128128e504efbe457bfcf50e01e269a82872a7738e3c1ac23870332d2ee'

async function loadStation({ arrival, terrain, sampleTtOffsetS }: WorldSource) {
  const bytes = await readFile(join(__dirname, 'publications', 'starter-zone-s000007-station-v1.json'), 'utf8')
  const publication = JSON.parse(bytes) as StationPublication, body = sampleTtOffsetS(0).bodies.find(({ id }) => id === arrival.bodyId)
  if (createHash('sha256').update(bytes).digest('hex') !== stationDigest || !body || publication.bodyId !== body.id) {
    throw Error('Unverified station publication')
  }
  return openStation(publication, { radiusM: terrain.radiusM, muM3PerS2: body.muM3PerS2 })
}

export async function openStarterCatalog() {
  const { catalog, worldBytes, motionBytes } = await loadWorld(true)
  const source = catalog.requireSource(starterWorldPublication)
  return { source, environment: await loadEnvironment(source), station: await loadStation(source), world: JSON.parse(worldBytes) as unknown,
    flight: await openVesperFlightKernel(worldBytes, motionBytes, starterWorldPublication) }
}
