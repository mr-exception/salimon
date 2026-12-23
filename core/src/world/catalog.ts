import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openVesperMotionSource } from './vesper-motion-source'

export interface WorldPublicationReference {
  readonly revision: string
  readonly worldDigest: string
  readonly motionDigest: string
}

type WorldSource = Awaited<ReturnType<typeof openVesperMotionSource>>

export const starterWorldPublication: WorldPublicationReference = Object.freeze({
  revision: 'starter-zone-s000007-v2',
  worldDigest: '8e5aca4f91b0f3724684b8839baac2c82b4e0be6a45db0d703369ebef33ae092',
  motionDigest: 'dd94c4330a5326febd94a0a6612349d042846e27a6e798f69490b30f727482df',
})

/** The two-site publication. Version 2 keeps its terrain, motion, sites and outcrops and only adds more. */
export const supersededStarterPublication: WorldPublicationReference = Object.freeze({
  revision: 'starter-zone-s000007-v1',
  worldDigest: '4787057d5ad190c7d9549dc6c36eccc8d5ff60fd54ec82c7bed54e03a75d3cb9',
  motionDigest: 'b6826e930e3fa310e4df035ea5d5c060e7b7d3eab06433fca865f7d6aada6524',
})

async function loadWorld(starter: boolean) {
  const root = join(__dirname, 'publications')
  const [worldBytes, motionBytes] = await Promise.all([
    readFile(join(root, starter ? 'starter-zone-s000007-v2.json' : 'starting-world-v1.json'), 'utf8'),
    readFile(join(root, starter ? 'starter-zone-s000007-motion-v2.json' : 'starting-motion-v1.json'), 'utf8'),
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
  return { catalog, worldBytes }
}

/** Load the immutable world selected for this owner. The archived Vesper reader is the default. */
export async function openWorldCatalog(requested?: WorldPublicationReference) {
  const { catalog } = await loadWorld(requested?.revision === starterWorldPublication.revision)
  if (requested) catalog.requireSource(requested)
  return catalog
}

export async function openStarterCatalog() {
  const { catalog, worldBytes } = await loadWorld(true)
  return { source: catalog.requireSource(starterWorldPublication), world: JSON.parse(worldBytes) as unknown }
}
