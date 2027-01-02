import { randomInt } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import { shipKey } from '../ship/ship-custody'
import type { WorldPublicationReference } from '../world/catalog'
import { canonicalStarterSiteKey, openStarterProvisioning, type ProvisioningAdmission, type ProvisioningPorts, type StarterAllocation,
  type StarterManifest } from './provisioning'
import { assertLifecycleFrame, requireLifecycleIds, type LifecycleAuthority, type LifecycleFrame } from './run-persistence'

type Point = LifecycleFrame['position']

export interface CanonicalStarterSite {
  readonly siteId: string
  readonly proofId: string
  readonly regionId: string
  readonly scout: Point
  readonly avatar: Point
  readonly pod: Point
  /** Bounds both the entire landed hull and the exterior avatar at this site. */
  readonly clearanceRadiusM: number
}

export interface StarterSitePublication {
  readonly version: 1
  readonly world: WorldPublicationReference
  readonly manifestId: string
  readonly planets: readonly {
    readonly planetId: string
    readonly earthDistanceLy: readonly [minimum: number, maximum: number]
    readonly sites: readonly CanonicalStarterSite[]
  }[]
}

interface StarterSiteAuthority extends LifecycleAuthority {
  /** Verify approved publication/manifest and site proof at the admitted tick. This includes
   * terrain contact, present obstructions, avatar survival, reachable resources and pod access.
   */
  verifySite(world: WorldPublicationReference, manifestId: string, allocation: StarterAllocation,
    context: ProvisioningAdmission, session: ClientSession): Promise<boolean>
  /** The sites that wait for a run, in the order in which to try them. Without it every free site will do, in random order. */
  readySites?(planetId: string, context: ProvisioningAdmission, session: ClientSession): Promise<readonly string[]>
  claimed?: ProvisioningPorts['claimed']
}

/** The reservation of a site has one of these keys. The second one is from before sites belonged to a planet. */
export const starterSiteKeys = (planetId: string, regionId: string, siteId: string) => [canonicalStarterSiteKey(planetId, siteId), shipKey(regionId, siteId)]

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

function allocationFor(planetId: string, site: CanonicalStarterSite, shipId: string): StarterAllocation {
  return { version: 1, siteId: site.siteId, proofId: site.proofId,
    landedScout: { version: 1, kind: 'planet-fixed', regionId: site.regionId, supportId: planetId, position: site.scout },
    exteriorAvatar: { version: 1, kind: 'planet-fixed', regionId: site.regionId, supportId: planetId, position: site.avatar },
    supportedPod: { version: 1, kind: 'ship-local', regionId: site.regionId, supportId: shipId, position: site.pod } }
}

/** Compose provisioning with an owner's verified starter-site publication. */
export function openCanonicalStarterProvisioning(db: Db, manifest: Extract<StarterManifest, { version: 2 }>,
  supplied: StarterSitePublication, ports: StarterSiteAuthority, clock?: Parameters<typeof openStarterProvisioning>[3]) {
  const catalog = structuredClone(supplied)
  if (catalog.version !== 1 || catalog.manifestId !== manifest.id || !Array.isArray(catalog.planets) ||
      !catalog.planets.length || catalog.planets.length !== manifest.startingPlanetIds.length) {
    throw Error('Starter site publication does not match the manifest')
  }
  const { world } = catalog
  const digest = (value: string) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  requireLifecycleIds(world.revision)
  if (!digest(world.worldDigest) || !digest(world.motionDigest)) throw Error('Invalid starter world publication reference')

  const planetIds = new Set<string>()
  const siteIds = new Set<string>()
  for (const { planetId, earthDistanceLy, sites } of catalog.planets) {
    const [minimum, maximum] = earthDistanceLy
    if (planetIds.has(planetId) || !manifest.startingPlanetIds.includes(planetId) ||
        !Number.isFinite(minimum) || !Number.isFinite(maximum) || minimum < 40 || maximum > 75 || minimum > maximum ||
        !Array.isArray(sites) || !sites.length) throw Error('Unqualified canonical starting planet')
    planetIds.add(planetId)
    const checked: CanonicalStarterSite[] = []
    for (const site of sites as readonly CanonicalStarterSite[]) {
      requireLifecycleIds(site.siteId, site.proofId)
      const { landedScout, exteriorAvatar, supportedPod } = allocationFor(planetId, site, 'qualification')
      for (const frame of [landedScout, exteriorAvatar, supportedPod]) assertLifecycleFrame(frame)
      const avatarOffset = distance(site.scout, site.avatar)
      if (siteIds.has(site.siteId) || !Number.isFinite(site.clearanceRadiusM) || avatarOffset === 0 ||
          site.clearanceRadiusM <= avatarOffset || checked.some(other =>
            distance(other.scout, site.scout) <= other.clearanceRadiusM + site.clearanceRadiusM)) {
        throw Error('Invalid or overlapping starter site clearance')
      }
      checked.push(site)
      siteIds.add(site.siteId)
    }
  }

  const reservations = db.collection<{ _id: string }>('starter_site_reservations')
  const verify = (site: StarterAllocation, context: ProvisioningAdmission, session: ClientSession) =>
    ports.verifySite(world, catalog.manifestId, site, context, session)
  return openStarterProvisioning(db, manifest, {
    authorize: (request, session) => ports.authorize(request, session),
    validateFrame: (frame, tick, session) => ports.validateFrame(frame, tick, session),
    transaction: ports.transaction?.bind(ports),
    verifyAllocation: (site, context, _shipId, session) => verify(site, context, session),
    ...(ports.claimed && { claimed: ports.claimed.bind(ports) }),
    async allocate(context, shipId, session) {
      if (ports.readySites) {
        for (const { planetId, sites } of catalog.planets) {
          for (const siteId of await ports.readySites(planetId, context, session)) {
            const site = sites.find(site => site.siteId === siteId && site.regionId === context.regionId)
            if (!site || await reservations.findOne({ _id: { $in: starterSiteKeys(planetId, context.regionId, siteId) } }, { session })) continue
            const allocation = allocationFor(planetId, site, shipId)
            if (await verify(allocation, context, session)) return allocation
          }
        }
        return null
      }
      const planets = catalog.planets.map(planet => ({ planetId: planet.planetId,
        sites: planet.sites.filter(site => site.regionId === context.regionId) })).filter(planet => planet.sites.length)
      while (planets.length) {
        const planetIndex = randomInt(planets.length)
        const { planetId, sites } = planets[planetIndex]!
        planets.splice(planetIndex, 1)
        while (sites.length) {
          const siteIndex = randomInt(sites.length)
          const site = sites[siteIndex]!
          sites.splice(siteIndex, 1)
          const reserved = await reservations.findOne({ _id: { $in: starterSiteKeys(planetId, context.regionId, site.siteId) } }, { session })
          if (reserved) continue
          const allocation = allocationFor(planetId, site, shipId)
          if (await verify(allocation, context, session)) return allocation
        }
      }
      return null
    },
  }, clock)
}
