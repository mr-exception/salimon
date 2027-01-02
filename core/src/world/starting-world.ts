import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SCOUT_FLIGHT, forecastFlight, readyForTakeoff, stepFlight, type FlightWorld, type ShipFlight } from '../flight/scout-flight'
import { publishedWorlds } from './catalog'
import { openWorldBundle, type DocumentSource, type OpenedWorld, type WorldBundle } from './registry'
import type { Vec3 } from './vector'

/** What the catalog says about a planet that gets a starting zone. Seeds are decimal text, because a number would round them. */
export interface StartingPlanet {
  readonly regionId: string
  readonly bodyId: string
  readonly starId: string
  readonly recipeDigest: string
  readonly terrainSeed: string
  readonly resourceSeed: string
  readonly earthDistanceLy: readonly [number, number]
  readonly radiusM: number
  readonly massKg: number
  readonly orbitM: number
  readonly periodS: number
  /** Where it is at the reference epoch and where it goes from there. */
  readonly axes?: readonly [Vec3, Vec3, Vec3]
  readonly starKg: number
  readonly starM: number
}
export interface StartingWorldDocuments { readonly bundle: WorldBundle; readonly files: Readonly<Record<string, string>> }

const sha256 = (bytes: string) => createHash('sha256').update(bytes).digest('hex')

/** The documents of a planet with the approved starting zone: the ground around the sites, the 16 sites, their outcrops, the conditions and the equipment
 * are those of the first planet under names of their own. Only the planet itself is another one. It is the way in which the three approved planets were made. */
export async function startingWorldDocuments({ regionId, bodyId, starId, recipeDigest, terrainSeed, resourceSeed, earthDistanceLy, radiusM, massKg, orbitM, periodS, axes, starKg, starM }: StartingPlanet): Promise<StartingWorldDocuments> {
  const [template] = publishedWorlds.bundles, files: Record<string, string> = {}
  if (!/^starter-[a-z0-9-]{1,80}$/.test(regionId) || ![terrainSeed, resourceSeed].every(seed => /^(0|[1-9]\d{0,19})$/.test(seed))) throw Error('Invalid starting planet')
  const read = async (file: string) => JSON.parse(await readFile(join(__dirname, 'publications', file), 'utf8')) as Record<string, any>
  const revision = (name: string) => `${regionId}-${name}-v1`
  function write(name: string, value: object, seeds: Readonly<Record<string, string>> = {}) {
    const bytes = Object.entries(seeds).reduce((text, [mark, digits]) => text.replace(`"${mark}"`, digits), JSON.stringify(value)), file = revision(name) + '.json'
    files[file] = bytes
    return { revision: revision(name), file, digest: sha256(bytes) }
  }
  const [firstZone, firstMotion, firstEnvironment] = await Promise.all([template!.world.file, template!.motion.file, template!.environment.file].map(read)) as [Record<string, any>, Record<string, any>, Record<string, any>]
  const zone = JSON.parse(JSON.stringify(firstZone).replaceAll(template!.regionId, regionId)) as Record<string, any>
  const world = write('world', { ...zone, revision: revision('world'), recipe_sha256: recipeDigest, planet: { id: bodyId }, star: { id: starId }, physical: { radius_meters: radiusM }, terrain: { ...zone.terrain, seed: 'TERRAIN' },
    resources: { ...zone.resources, seed: 'RESOURCES' }, starter: { ...zone.starter, earthDistanceLy, manifest: { ...zone.starter.manifest, id: revision('manifest'), startingPlanetIds: [bodyId] } } }, { TERRAIN: terrainSeed, RESOURCES: resourceSeed })
  const { file, digest } = write('motion', { ...firstMotion, world_sha256: world.digest, semi_major_axis_meters: orbitM, period_seconds: periodS, ...(axes && { axes }),
    star_mass_kg: starKg, planet_mass_kg: massKg, star_radius_meters: starM, planet_radius_meters: radiusM })
  const environment = write('environment', { ...firstEnvironment, revision: revision('environment'), bodyId })
  return { files, bundle: { bodyId, starId, regionId, world, motion: { file, digest }, environment, station: null } }
}

/** The planet cannot hold new runs. Every try says the same. */
export class UnqualifiedWorld extends Error {}

/** What was shown about a starting planet before anybody can begin there. */
export interface StartingWorldEvidence {
  readonly sites: number
  readonly gravityMps2: number
  /** Part of the starting charge that the way up and the way back need in the worse case. */
  readonly flightShare: number
  /** Days that the pod runs on its durability, and days that the starting charge feeds it with all systems of the ship on. */
  readonly podDays: number
  readonly chargeDays: number
}
const requiredPodDays = 10, ticksPerDay = 86_400 * 60

/** Open the documents with every check of a starting planet, and then fly there. It throws if a new run could not begin, leave or wait safely. */
export async function qualifyStartingWorld({ bundle, files }: StartingWorldDocuments, pause: () => Promise<unknown> = async () => undefined): Promise<{ readonly world: OpenedWorld; readonly evidence: StartingWorldEvidence }> {
  const source: DocumentSource = async file => {
    const bytes = files[file]
    if (bytes === undefined) throw Error('Missing publication ' + file)
    return bytes
  }
  const world = await openWorldBundle(bundle, source), { muM3PerS2, radiusM } = world.source.sampleTtOffsetS(0).bodies.find(({ id }) => id === bundle.bodyId)!
  const { core, pod } = world.world.starter.manifest, kernel = world.flight
  const podDays = pod.maximumDurability / pod.wearPerTick / ticksPerDay, chargeDays = core.power.freeQ / (pod.watts + core.systemsWatts) / ticksPerDay
  if (podDays < requiredPodDays || chargeDays < requiredPodDays) throw new UnqualifiedWorld('The pod would not last in isolation')

  const flown = (factor: number): FlightWorld => ({ frameId: kernel.frameId, muM3PerS2, kernel: { ...kernel, step: (state, seconds, thrust) =>
    kernel.step(state, seconds, thrust && { ...thrust, powerW: thrust.powerW * factor, fundedJ: thrust.powerW * factor * seconds }) } })
  const nominal = flown(1), site = world.source.terrain.surfacePointM(world.sites[0]!.scout as [number, number])
  const start = readyForTakeoff(site, nominal, SCOUT_FLIGHT.dryMassKg, 3e7), up = await forecastFlight(start, nominal, pause)
  if (!up) throw new UnqualifiedWorld('The Scout cannot take off')
  let most = 0
  // The engines of a worn ship are up to 5% weaker than the forecast says.
  for (const factor of [1, 0.95]) {
    const on = flown(factor), fly = async (flight: ShipFlight, budget: number) => {
      let spent = 0, rounds = 0, now = flight
      for (;;) {
        const step = stepFlight(now, on, 15, quanta => (spent += quanta) <= budget)
        if (++rounds % 64 === 0) await pause()
        if (step.kind !== 'flying') return step
        now = step.flight
        if (!now.program) return step
      }
    }
    const climbed = await fly(start, up.reserveQ)
    if (climbed.kind !== 'flying' || !climbed.flight.orbiting) throw new UnqualifiedWorld('The Scout does not reach an orbit')
    const landing: ShipFlight = { ...climbed.flight, program: { kind: 'landing' } }, down = await forecastFlight(landing, nominal, pause), end = down && await fly(landing, down.reserveQ)
    if (!end || end.kind !== 'landed' || !(end.speedMps < SCOUT_FLIGHT.maxTouchdownMps)) throw new UnqualifiedWorld('The Scout does not land again')
    most = Math.max(most, up.reserveQ + down.reserveQ)
  }
  if (!(most < core.power.freeQ)) throw new UnqualifiedWorld('The starting charge does not pay for a flight')
  return { world, evidence: { sites: world.sites.length, gravityMps2: muM3PerS2 / radiusM ** 2, flightShare: most / core.power.freeQ, podDays, chargeDays } }
}
