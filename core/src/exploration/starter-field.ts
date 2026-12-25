import type { openStarterCatalog } from '../world/catalog'
import { LANDMARK_LABELS, openSurfaceField, type FieldWorld } from './surface-field'

type Starter = Awaited<ReturnType<typeof openStarterCatalog>>

/** Exploration of the live starting zone. Its flat ground has no published ridges or boulders, so the
 * outcrops are its only features that a player can inspect. */
export function openStarterField({ source, world }: Pick<Starter, 'source' | 'world'>) {
  const { recipe_sha256: geography, starter: { regionId }, resources } = world as { recipe_sha256: string;
    starter: { regionId: string }; resources: { outcrops: readonly { id: string }[] } }
  return openSurfaceField({ regionId, bodyId: source.arrival.bodyId, radiusM: source.terrain.radiusM, geography,
    landmarks: resources.outcrops.map(({ id }): FieldWorld['landmarks'][number] => {
      const { material, positionM } = source.arrivalOutcrop(id)!
      const label = LANDMARK_LABELS[material]
      if (!label) throw Error('Published outcrop is no known feature')
      return { id, label, position: positionM }
    }) })
}
