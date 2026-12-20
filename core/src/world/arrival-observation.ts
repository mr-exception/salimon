import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { requireLifecycleIds, type LifecycleCommand } from '../characters/run-persistence'
import { nonnegative, shipKey, shipTransaction, verifyShipTick } from '../ship/ship-custody'
import { resolveArrivalSite } from './arrival-site'
import type { openWorldCatalog, WorldPublicationReference } from './catalog'

type Catalog = Awaited<ReturnType<typeof openWorldCatalog>>
type Context = Omit<LifecycleCommand<never>, 'intent'>
type Epoch = Parameters<typeof resolveArrivalSite>[3]

export interface ArrivalObservationAuthority {
  /** Supply the epoch from the regional owner and only the outcrops visible to this observer. */
  authorize(context: Context, siteId: string, session: ClientSession): Promise<{
    readonly epoch: Epoch
    readonly visibleOutcropIds: readonly string[]
  } | null>
}

interface Depletion {
  readonly _id: string
  readonly siteId: string
  readonly outcropId: string
  readonly publication: WorldPublicationReference
  readonly removedGrams: number
}

/** Read one authorized canonical site snapshot. Depletion remains owned by the gathering boundary. */
export function openArrivalObservation(db: Db, catalog: Catalog, authority: ArrivalObservationAuthority) {
  const deltas = db.collection<Depletion>('world_outcrop_depletion')
  return {
    read(context: Context, reference: WorldPublicationReference, bodyId: string) {
      const admitted = structuredClone(context)
      const publication = structuredClone(reference)
      requireLifecycleIds(admitted.accountId, admitted.actorId, admitted.regionId, admitted.operationId)
      verifyShipTick(admitted.tick)
      const source = catalog.requireSource(publication)
      if (bodyId !== source.arrival.bodyId) throw Error('Unknown canonical arrival body')
      const siteId = `site:${bodyId}:arrival`
      return db.client.withSession(session => session.withTransaction(async () => {
        const observation = await authority.authorize(admitted, siteId, session)
        if (!observation) throw Error('Arrival observation not authorized')
        const snapshot = resolveArrivalSite(catalog, publication, bodyId, observation.epoch)
        const outcrops = []
        for (const id of new Set(observation.visibleOutcropIds)) {
          const outcrop = source.arrivalOutcrop(id)
          if (!outcrop) throw Error('Unknown visible outcrop')
          const delta = await deltas.findOne({ _id: shipKey(siteId, id) }, { session })
          const removed = delta?.removedGrams ?? 0
          if (delta && (delta.siteId !== siteId || delta.outcropId !== id || !isDeepStrictEqual(delta.publication, publication) ||
              !nonnegative(delta.removedGrams) || removed > outcrop.initialGrams)) throw Error('Invalid arrival depletion')
          outcrops.push({ ...outcrop, remainingGrams: outcrop.initialGrams - removed })
        }
        return { ...snapshot, outcrops }
      }, shipTransaction))
    },
  }
}
