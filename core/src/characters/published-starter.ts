import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import type { Clock } from '../accounts/lifecycle'
import { WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { SCOUT_POD_BERTH } from '../movement/scout-geometry'
import { nonnegative, shipKey } from '../ship/ship-custody'
import { openStarterCatalog, starterWorldPublication } from '../world/catalog'
import { openCanonicalStarterProvisioning, type CanonicalStarterSite } from './canonical-starter-allocation'
import type { ProvisioningAdmission, StarterAllocation, StarterManifest } from './provisioning'
import type { LifecycleAuthority } from './run-persistence'

type Point = readonly [number, number]
type Supply = Extract<StarterManifest, { version: 2 }>
type Material = keyof typeof WHOLE_ITEM_CATALOG
interface AuthoredZone {
  readonly starter: {
    readonly regionId: string
    readonly earthDistanceLy: readonly [number, number]
    readonly environment: { readonly temperatureC: number; readonly radiation: number;
      readonly toxicity: number; readonly safeHalfWidthM: number }
    readonly siteClearanceM: number
    readonly resourceWalkLimitM: number
    readonly pod: CanonicalStarterSite['pod']
    readonly sites: readonly { readonly id: string; readonly scout: Point;
      readonly avatar: Point; readonly resources: readonly string[] }[]
    readonly manifest: Supply
  }
  readonly resources: { readonly outcrops: readonly { readonly id: string; readonly tangent_xz_meters: Point }[] }
}

interface StarterRegionOwner extends LifecycleAuthority {
  /** Confirm current dynamic hull/avatar clearance under the admitted tick and transaction. */
  verifyClearance(allocation: StarterAllocation, context: ProvisioningAdmission, session: ClientSession): Promise<boolean>
}

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])

function pathClearance(from: Point, through: Point, center: Point) {
  const [dx, dz] = [through[0] - from[0], through[1] - from[1]]
  const progress = ((center[0] - from[0]) * dx + (center[1] - from[1]) * dz) / (dx * dx + dz * dz)
  const t = Math.max(0, Math.min(1, progress))
  return distance(center, [from[0] + t * dx, from[1] + t * dz])
}

/** Use the pinned world publication and starter equipment under the regional owner. */
export async function openPublishedStarterProvisioning(db: Db, owner: StarterRegionOwner, clock?: Clock) {
  const { source, world } = await openStarterCatalog()
  const authored = world as AuthoredZone
  const { regionId, manifest, sites, environment, siteClearanceM, pod, resourceWalkLimitM, earthDistanceLy } = authored.starter
  const planetId = source.arrival.bodyId
  const hull = source.arrival.shipClearanceRadiusM
  const cap = source.arrival.authoredCapRadiusM
  const bySite = new Map<string, { id: string; initialGrams: number; itemGrams: number }[]>()
  const outcropMap = new Map(authored.resources.outcrops.map(item => [item.id, item.tangent_xz_meters]))
  // The authored zone uses the same no-exposure sample as the approved starting region.
  const safe = (point: Point, extent = 0) => Math.hypot(...point) + extent <= cap &&
    Math.max(...point.map(Math.abs)) + extent <= environment.safeHalfWidthM
  if (environment.temperatureC !== 24 || environment.toxicity !== 0 || environment.radiation !== 0 ||
      hull >= siteClearanceM || pod[0] !== SCOUT_POD_BERTH[0] || pod[1] !== 0 || pod[2] !== SCOUT_POD_BERTH[1]) {
    throw Error('Starter environment or Scout pod berth is unsupported')
  }
  const qualified = sites.map(site => {
    if (!safe(site.scout, siteClearanceM) || !safe(site.avatar, 0.5) || distance(site.scout, site.avatar) <= hull + 0.5 ||
        site.avatar[0] !== site.scout[0] || site.avatar[1] <= site.scout[1]) throw Error('Unsupported starter footprint')
    const material = new Set<string>()
    const resources = site.resources.map(id => {
      const position = outcropMap.get(id)
      const outcrop = source.arrivalOutcrop(id)
      const kind = outcrop?.material as Material | undefined
      const item = kind && Object.hasOwn(WHOLE_ITEM_CATALOG, kind) ? WHOLE_ITEM_CATALOG[kind] : undefined
      if (!position || !outcrop || !kind || !item ||
          !safe(position, 0.5) || distance(site.avatar, position) > resourceWalkLimitM ||
          sites.some(other => !(pathClearance(site.avatar, position, other.scout) > hull + 0.5))) {
        throw Error('Starter resource path is unqualified')
      }
      material.add(kind)
      return { id, initialGrams: outcrop.initialGrams, itemGrams: item.gramsPerItem }
    })
    if (!material.has('mineral') || !material.has('biomass')) throw Error('Missing starter resource')
    bySite.set(site.id, resources)
    return { regionId, siteId: site.id, proofId: site.id + ':v1',
      scout: source.terrain.surfacePointM(site.scout), avatar: source.terrain.surfacePointM(site.avatar),
      pod, clearanceRadiusM: siteClearanceM }
  })
  const arrival = `site:${planetId}:arrival`
  const depletion = db.collection<{ _id: string; siteId: string; outcropId: string;
    publication: typeof starterWorldPublication; removedGrams: number }>('world_outcrop_depletion')
  return openCanonicalStarterProvisioning(db, manifest, { version: 1, world: starterWorldPublication,
    manifestId: manifest.id, planets: [{ planetId, earthDistanceLy, sites: qualified }] }, {
    authorize: (command, session) => owner.authorize(command, session),
    validateFrame: (frame, tick, session) => owner.validateFrame(frame, tick, session),
    transaction: owner.transaction?.bind(owner),
    async verifySite(_world, _manifest, allocation, context, session) {
      const resources = bySite.get(allocation.siteId)
      if (!resources || !await owner.verifyClearance(allocation, context, session)) return false
      for (const resource of resources) {
        const row = await depletion.findOne({ _id: shipKey(arrival, resource.id) }, { session })
        const removed = row?.removedGrams ?? 0
        if (row && (row.siteId !== arrival || row.outcropId !== resource.id ||
            !isDeepStrictEqual(row.publication, starterWorldPublication) || !nonnegative(removed))) return false
        if (resource.initialGrams - removed < resource.itemGrams) return false
      }
      return true
    },
  }, clock)
}
