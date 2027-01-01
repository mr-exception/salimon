import { WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { SCOUT_POD_BERTH } from '../movement/scout-geometry'
import type { StarterManifest } from '../characters/provisioning'
import type { openVesperMotionSource } from './vesper-motion-source'

type Point = readonly [number, number]
type Material = keyof typeof WHOLE_ITEM_CATALOG

/** What the publication of a world says about its starting zone, in metres of the chart around the zone's centre. */
export interface AuthoredZone {
  readonly starter: {
    readonly regionId: string
    readonly earthDistanceLy: readonly [minimum: number, maximum: number]
    readonly environment: { readonly temperatureC: number; readonly radiation: number; readonly toxicity: number; readonly safeHalfWidthM: number }
    readonly siteClearanceM: number
    readonly resourceWalkLimitM: number
    readonly pod: readonly [number, number, number]
    readonly sites: readonly { readonly id: string; readonly scout: Point; readonly avatar: Point; readonly resources: readonly string[] }[]
    readonly manifest: Extract<StarterManifest, { version: 2 }>
  }
  readonly resources: { readonly outcrops: readonly { readonly id: string; readonly tangent_xz_meters: Point }[] }
}

/** The interval in which the owner wants starting planets. */
const distanceLy = { minimum: 40, maximum: 75 }
const avatarRadiusM = 0.5
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])

function pathClearance(from: Point, through: Point, center: Point) {
  const [dx, dz] = [through[0] - from[0], through[1] - from[1]]
  const progress = ((center[0] - from[0]) * dx + (center[1] - from[1]) * dz) / (dx * dx + dz * dz)
  const t = Math.max(0, Math.min(1, progress))
  return distance(center, [from[0] + t * dx, from[1] + t * dz])
}

/** Every site of a starting zone with its own resources. It throws if one of them could not hold a new run. */
export function qualifiedStarterSites({ starter, resources }: AuthoredZone, { arrival, arrivalOutcrop }: Awaited<ReturnType<typeof openVesperMotionSource>>) {
  const { sites, environment, siteClearanceM, pod, resourceWalkLimitM, earthDistanceLy: [nearest, farthest] } = starter
  const hull = arrival.shipClearanceRadiusM, cap = arrival.authoredCapRadiusM
  const outcrops = new Map(resources.outcrops.map(({ id, tangent_xz_meters }) => [id, tangent_xz_meters]))
  // The authored zone uses the same no-exposure sample as the approved starting region.
  const safe = (point: Point, extent: number) => Math.hypot(...point) + extent <= cap &&
    Math.max(...point.map(Math.abs)) + extent <= environment.safeHalfWidthM
  if (!(nearest >= distanceLy.minimum && nearest <= farthest && farthest <= distanceLy.maximum)) throw Error('Unqualified canonical starting planet')
  if (environment.temperatureC !== 24 || environment.toxicity !== 0 || environment.radiation !== 0 ||
      hull >= siteClearanceM || pod[0] !== SCOUT_POD_BERTH[0] || pod[1] !== 0 || pod[2] !== SCOUT_POD_BERTH[1]) {
    throw Error('Starter environment or Scout pod berth is unsupported')
  }
  if (!sites.length) throw Error('Starting zone has no site')
  return sites.map((site, index) => {
    if (!safe(site.scout, siteClearanceM) || !safe(site.avatar, avatarRadiusM) || distance(site.scout, site.avatar) <= hull + avatarRadiusM ||
        site.avatar[0] !== site.scout[0] || site.avatar[1] <= site.scout[1] ||
        sites.slice(0, index).some(other => distance(other.scout, site.scout) <= 2 * siteClearanceM)) throw Error('Unsupported starter footprint')
    const material = new Set<string>()
    const supplies = site.resources.map(id => {
      const position = outcrops.get(id), outcrop = arrivalOutcrop(id)
      const kind = outcrop?.material as Material | undefined
      const item = kind && Object.hasOwn(WHOLE_ITEM_CATALOG, kind) ? WHOLE_ITEM_CATALOG[kind] : undefined
      if (!position || !outcrop || !kind || !item ||
          !safe(position, avatarRadiusM) || distance(site.avatar, position) > resourceWalkLimitM ||
          sites.some(other => !(pathClearance(site.avatar, position, other.scout) > hull + avatarRadiusM))) {
        throw Error('Starter resource path is unqualified')
      }
      material.add(kind)
      return { id, initialGrams: outcrop.initialGrams, itemGrams: item.gramsPerItem }
    })
    if (!material.has('mineral') || !material.has('biomass')) throw Error('Missing starter resource')
    return { ...site, supplies }
  })
}
