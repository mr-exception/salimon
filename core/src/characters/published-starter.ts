import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import type { Clock } from '../accounts/lifecycle'
import { worldReference, type OpenedWorld } from '../world/registry'
import { arrivalSiteId, outcropDepletion } from '../world/outcrop-depletion'
import { openCanonicalStarterProvisioning } from './canonical-starter-allocation'
import type { StarterPlace } from '../universe/pool'
import { noStartingSite, type ProvisioningAdmission, type StarterAllocation } from './provisioning'
import type { LifecycleAuthority } from './run-persistence'

interface StarterRegionOwner extends LifecycleAuthority {
  /** Confirm current dynamic hull/avatar clearance under the admitted tick and transaction. */
  /** Take only starts that the pool holds ready. */
  readonly pool?: { ready(regionId: string, session: ClientSession): Promise<readonly StarterPlace[]>; claim(place: StarterPlace, run: { readonly runId: string; readonly shipId: string }, session: ClientSession): Promise<void> }
  verifyClearance(allocation: StarterAllocation, context: ProvisioningAdmission, session: ClientSession): Promise<boolean>
}

/** Use the pinned world publication and starter equipment under the regional owner. */
export function openPublishedStarterProvisioning(db: Db, { bundle, source, world, sites }: OpenedWorld, owner: StarterRegionOwner, clock?: Clock) {
  const publication = worldReference(bundle)
  const { regionId, manifest, siteClearanceM, pod, earthDistanceLy } = world.starter
  const planetId = source.arrival.bodyId
  const bySite = new Map(sites.map(({ id, supplies }) => [id, supplies]))
  const qualified = sites.map(site => ({ regionId, siteId: site.id, proofId: site.id + ':v1',
    scout: source.terrain.surfacePointM(site.scout), avatar: source.terrain.surfacePointM(site.avatar),
    pod, clearanceRadiusM: siteClearanceM }))
  const depletion = outcropDepletion(db, publication, arrivalSiteId(planetId))
  const { pool } = owner
  return openCanonicalStarterProvisioning(db, manifest, { version: 1, world: publication,
    manifestId: manifest.id, planets: [{ planetId, earthDistanceLy, sites: qualified }] }, {
    authorize: (command, session) => owner.authorize(command, session),
    validateFrame: (frame, tick, session) => owner.validateFrame(frame, tick, session),
    transaction: owner.transaction?.bind(owner),
    ...(pool && {
      async readySites(planetId: string, { regionId }: ProvisioningAdmission, session: ClientSession) {
        return (await pool.ready(regionId, session)).filter(place => place.bodyId === planetId && isDeepStrictEqual(place.publication, publication)).map(({ siteId }) => siteId)
      },
      async claimed({ siteId, landedScout }: StarterAllocation, run: { readonly runId: string; readonly shipId: string }, session: ClientSession) {
        const place = (await pool.ready(landedScout.regionId, session)).find(place => place.siteId === siteId)
        if (!place) throw Error(noStartingSite)
        await pool.claim(place, run, session)
      },
    }),
    async verifySite(_world, _manifest, allocation, context, session) {
      const resources = bySite.get(allocation.siteId)
      if (!resources || !await owner.verifyClearance(allocation, context, session)) return false
      for (const resource of resources) {
        if (resource.initialGrams - await depletion.removedGrams(resource, session) < resource.itemGrams) return false
      }
      return true
    },
  }, clock)
}
