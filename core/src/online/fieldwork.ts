import type { openSurfaceField } from '../exploration/surface-field'
import type { LiveTick } from '../ship/ship-custody'
import { inWorld, type OnlineState, type VisitRequest } from './region-state'

/** What characters do outdoors with their notebook. */
export function openFieldwork(field: ReturnType<typeof openSurfaceField>) {
  return {
    /** The next character that stands in another region than its latest visit names. Seeing or loading a region is no visit. */
    arrival({ avatars, journals }: OnlineState, { fence, tick }: LiveTick): VisitRequest | undefined {
      const arrived = Object.keys(journals).sort().flatMap((runId): VisitRequest[] => {
        const avatar = avatars[runId]
        if (!inWorld(avatar, fence) || avatar.grace || avatar.frame.kind !== 'planet-fixed') return []
        const { revision, entries } = journals[runId]!.visits
        const visit = field.visit(avatar.frame)
        return entries.at(-1)?.regionId === visit.regionId ? [] : [{ kind: 'visit', avatar, revision, visit }]
      })
      // The first candidate rotates so that no one waits forever.
      return arrived[Number(BigInt(tick) % BigInt(arrived.length || 1))]
    },
  }
}
