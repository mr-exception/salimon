import type { ClientSession, Db } from 'mongodb'
import { requireLifecycleIds, type LifecycleCommand } from '../characters/run-persistence'
import { shipTransaction, verifyShipTick, type LiveTick } from '../ship/ship-custody'
import { resolveArrivalSite } from './arrival-site'
import type { openWorldCatalog, WorldPublicationReference } from './catalog'
import { arrivalSiteId, outcropDepletion } from './outcrop-depletion'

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

function prepare(catalog: Catalog, context: Context, reference: WorldPublicationReference, bodyId: string) {
  const admitted = structuredClone(context)
  const publication = structuredClone(reference)
  requireLifecycleIds(admitted.accountId, admitted.actorId, admitted.regionId, admitted.operationId)
  verifyShipTick(admitted.tick)
  const source = catalog.requireSource(publication)
  if (bodyId !== source.arrival.bodyId) throw Error('Unknown canonical arrival body')
  return { admitted, publication, source, bodyId, siteId: arrivalSiteId(bodyId) }
}

async function projectArrival(db: Db, catalog: Catalog, request: ReturnType<typeof prepare>, epoch: Epoch,
  visible: readonly string[] | null, session: ClientSession) {
  if (!visible) throw Error('Arrival observation not authorized')
  const { publication, source, bodyId, siteId } = request
  const snapshot = resolveArrivalSite(catalog, publication, bodyId, epoch)
  const depletion = outcropDepletion(db, publication, siteId)
  const outcrops = []
  for (const id of new Set(visible)) {
    const outcrop = source.arrivalOutcrop(id)
    if (!outcrop) throw Error('Unknown visible outcrop')
    const removed = await depletion.removedGrams(outcrop, session)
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
