import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openVesperMotionSource } from './vesper-motion-source'

export interface WorldPublicationReference {
  readonly revision: string
  readonly worldDigest: string
  readonly motionDigest: string
}

type WorldSource = Awaited<ReturnType<typeof openVesperMotionSource>>

/** Load the approved bytes shipped beside the Core artifact. Missing or invalid data rejects startup of this source. */
export async function openWorldCatalog() {
  const root = join(__dirname, 'publications')
  const [worldBytes, motionBytes] = await Promise.all([
    readFile(join(root, 'starting-world-v1.json'), 'utf8'),
    readFile(join(root, 'starting-motion-v1.json'), 'utf8'),
  ])
  const source = await openVesperMotionSource(worldBytes, motionBytes)
  const publication: WorldPublicationReference = {
    revision: source.worldRevision, worldDigest: source.worldDigest, motionDigest: source.motionDigest,
  }
  return {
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
}
