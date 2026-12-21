import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { requireLifecycleIds, type LifecycleCommand } from '../characters/run-persistence'
import { nonnegative, shipKey, shipTransaction, verifyShipTick, type LiveTick } from '../ship/ship-custody'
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

export interface RegionalObservationOwner {
  observe<T>(regionId: string, tick: LiveTick, publication: WorldPublicationReference,
    read: (epoch: Epoch, session: ClientSession) => Promise<T>): Promise<T>
}

export interface ArrivalScannerAuthority {
  /** Resolve the active actor, site reach and current scanner visibility in this transaction. */
  visibleOutcrops(context: Context, siteId: string, session: ClientSession): Promise<readonly string[] | null>
}

interface Depletion {
  readonly _id: string
  readonly siteId: string
  readonly outcropId: string
  readonly publication: WorldPublicationReference
  readonly removedGrams: number
}

function prepare(catalog: Catalog, context: Context, reference: WorldPublicationReference, bodyId: string) {
  const admitted = structuredClone(context)
  const publication = structuredClone(reference)
  requireLifecycleIds(admitted.accountId, admitted.actorId, admitted.regionId, admitted.operationId)
  verifyShipTick(admitted.tick)
  const source = catalog.requireSource(publication)
  if (bodyId !== source.arrival.bodyId) throw Error('Unknown canonical arrival body')
  return { admitted, publication, source, bodyId, siteId: `site:${bodyId}:arrival` }
}

async function projectArrival(db: Db, catalog: Catalog, request: ReturnType<typeof prepare>, epoch: Epoch,
  visible: readonly string[] | null, session: ClientSession) {
  if (!visible) throw Error('Arrival observation not authorized')
  const { publication, source, bodyId, siteId } = request
  const snapshot = resolveArrivalSite(catalog, publication, bodyId, epoch)
  const deltas = db.collection<Depletion>('world_outcrop_depletion')
  const outcrops = []
  for (const id of new Set(visible)) {
    const outcrop = source.arrivalOutcrop(id)
    if (!outcrop) throw Error('Unknown visible outcrop')
    const delta = await deltas.findOne({ _id: shipKey(siteId, id) }, { session })
    const removed = delta?.removedGrams ?? 0
    if (delta && (delta.siteId !== siteId || delta.outcropId !== id || !isDeepStrictEqual(delta.publication, publication) ||
        !nonnegative(delta.removedGrams) || removed > outcrop.initialGrams)) throw Error('Invalid arrival depletion')
    outcrops.push({ ...outcrop, remainingGrams: outcrop.initialGrams - removed })
  }
  return { ...snapshot, outcrops }
}

/** Internal reader for qualification owners which supply their own verified epoch. */
export function openArrivalObservation(db: Db, catalog: Catalog, authority: ArrivalObservationAuthority) {
  return {
    read(context: Context, reference: WorldPublicationReference, bodyId: string) {
      const request = prepare(catalog, context, reference, bodyId)
      return db.client.withSession(session => session.withTransaction(async () => {
        const observation = await authority.authorize(request.admitted, request.siteId, session)
        if (!observation) throw Error('Arrival observation not authorized')
        return projectArrival(db, catalog, request, observation.epoch, observation.visibleOutcropIds, session)
      }, shipTransaction))
    },
  }
}

/** Internal World composition for the production regional scheduler and scanner authority. */
export function openFencedArrivalObservation(db: Db, catalog: Catalog, owner: RegionalObservationOwner,
  scanner: ArrivalScannerAuthority) {
  return {
    read(context: Context, reference: WorldPublicationReference, bodyId: string) {
      const request = prepare(catalog, context, reference, bodyId)
      const { admitted, siteId, publication } = request
      return owner.observe(admitted.regionId, admitted.tick, publication, async (epoch, session) => {
        const visible = await scanner.visibleOutcrops(admitted, siteId, session)
        return projectArrival(db, catalog, request, epoch, visible, session)
      })
    },
  }
}
