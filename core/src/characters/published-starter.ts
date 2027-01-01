import type { ClientSession, Db } from 'mongodb'
import type { Clock } from '../accounts/lifecycle'
import { openStarterCatalog, starterWorldPublication } from '../world/catalog'
import { arrivalSiteId, outcropDepletion } from '../world/outcrop-depletion'
import { openCanonicalStarterProvisioning } from './canonical-starter-allocation'
import type { ProvisioningAdmission, StarterAllocation } from './provisioning'
import type { LifecycleAuthority } from './run-persistence'

interface StarterRegionOwner extends LifecycleAuthority {
  /** Confirm current dynamic hull/avatar clearance under the admitted tick and transaction. */
  verifyClearance(allocation: StarterAllocation, context: ProvisioningAdmission, session: ClientSession): Promise<boolean>
}

/** Use the pinned world publication and starter equipment under the regional owner. */
export async function openPublishedStarterProvisioning(db: Db, owner: StarterRegionOwner, clock?: Clock) {
  const { source, world, sites } = await openStarterCatalog()
  const { regionId, manifest, siteClearanceM, pod, earthDistanceLy } = world.starter
  const planetId = source.arrival.bodyId
  const bySite = new Map(sites.map(({ id, supplies }) => [id, supplies]))
  const qualified = sites.map(site => ({ regionId, siteId: site.id, proofId: site.id + ':v1',
    scout: source.terrain.surfacePointM(site.scout), avatar: source.terrain.surfacePointM(site.avatar),
    pod, clearanceRadiusM: siteClearanceM }))
  const depletion = outcropDepletion(db, starterWorldPublication, arrivalSiteId(planetId))
  return openCanonicalStarterProvisioning(db, manifest, { version: 1, world: starterWorldPublication,
    manifestId: manifest.id, planets: [{ planetId, earthDistanceLy, sites: qualified }] }, {
    authorize: (command, session) => owner.authorize(command, session),
    validateFrame: (frame, tick, session) => owner.validateFrame(frame, tick, session),
    transaction: owner.transaction?.bind(owner),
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
