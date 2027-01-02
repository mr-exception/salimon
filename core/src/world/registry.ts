import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openVesperFlightKernel } from '../flight/vesper-flight-kernel'
import { openEnvironment, type EnvironmentPublication } from './environment'
import { qualifiedStarterSites, type AuthoredZone } from './starter-sites'
import { openStation, type StationPublication } from './station'
import type { Vec3 } from './vector'
import type { WorldDefinition } from '../gameplay-network/protocol'
import { openVesperMotionSource } from './vesper-motion-source'

/** A document file in the publications folder. It never changes after its publication. */
interface PinnedDocument { readonly revision: string; readonly file: string; readonly digest: string }

/** Everything that is published about one planet where runs can begin. The documents of one bundle only fit each other. */
export interface WorldBundle {
  readonly bodyId: string
  readonly starId: string
  /** The one region of Core that simulates this planet. */
  readonly regionId: string
  /** Body, terrain, resources and starting zone. This digest and the one of the motion do not count the last newline. */
  readonly world: PinnedDocument
  readonly motion: Omit<PinnedDocument, 'revision'>
  readonly environment: PinnedDocument
  readonly station: PinnedDocument | null
}

/** All planets of one universe. Another planet or document makes another revision. */
export interface WorldRegistry { readonly version: 1; readonly revision: string; readonly bundles: readonly WorldBundle[] }

export interface MotionDocument {
  readonly semi_major_axis_meters: number
  readonly period_seconds: number
  readonly eccentricity: number
  readonly phase_radians: number
  readonly axes: readonly (readonly number[])[]
  readonly star_mass_kg: number
  readonly planet_mass_kg: number
  readonly star_radius_meters: number
}
interface WorldDocument extends AuthoredZone {
  readonly version: number
  readonly revision: string
  readonly recipe_sha256: string
  readonly planet: { readonly id: string }
  readonly star: { readonly id: string }
  readonly terrain: { readonly landing_cap_radius_meters: number; readonly ridge_frequency: number }
}

const sha256 = (bytes: string) => createHash('sha256').update(bytes).digest('hex')
const largestSeed = 0xffff_ffff_ffff_ffffn
const known = /^[A-Za-z0-9:._-]{1,128}$/, hash = /^[a-f0-9]{64}$/

/** What an owner of a universe pins. Two registries with one reference have the same planets and documents. */
export type RegistryReference = ReturnType<typeof registryReference>
export function registryReference({ version, revision, bundles }: WorldRegistry) {
  return { revision, digest: sha256(JSON.stringify([version, revision, bundles.map(({ bodyId, starId, regionId, world, motion, environment, station }) =>
    [bodyId, starId, regionId, world.revision, world.digest, motion.digest, environment.revision, environment.digest, station?.revision ?? null, station?.digest ?? null])])) }
}

/** The seeds of a world, read from its text because `JSON.parse` would round them. Each purpose has a seed of its own. */
function seedsOf(worldBytes: string) {
  const seed = (domain: string) => new RegExp(`"${domain}":\\{"algorithm_version":1,"seed":(0|[1-9]\\d{0,19})[,}]`).exec(worldBytes)?.[1]
  const terrain = seed('terrain'), resources = seed('resources')
  if (terrain === undefined || resources === undefined || terrain === resources ||
      [terrain, resources].some(digits => BigInt(digits) > largestSeed)) throw Error('Unsupported seeds of a world publication')
  return { terrain: BigInt(terrain), resources: BigInt(resources) }
}

/** Where the documents are: a folder, or a reader by file name. Their digests are checked either way. */
export type DocumentSource = string | ((file: string) => Promise<string>)

/** Open and verify all documents of one planet. Anything missing, changed or unfitting throws. */
export async function openWorldBundle(bundle: WorldBundle, root: DocumentSource = join(__dirname, 'publications')) {
  const { bodyId, starId, regionId } = bundle
  const read = (file: string) => {
    if (!/^[a-z0-9-]+\.json$/.test(file)) throw Error('Invalid publication file')
    return typeof root === 'string' ? readFile(join(root, file), 'utf8') : root(file)
  }
  async function supplement<Publication extends { readonly revision: string; readonly bodyId: string }>({ file, digest, revision }: PinnedDocument) {
    const bytes = await read(file)
    if (sha256(bytes) !== digest) throw Error('Unverified publication ' + file)
    const publication = JSON.parse(bytes) as Publication
    if (publication.revision !== revision || publication.bodyId !== bodyId) throw Error('Publication ' + file + ' belongs to another world')
    return publication
  }
  const [worldBytes, motionBytes, environmentPublication, stationPublication] = await Promise.all([read(bundle.world.file), read(bundle.motion.file),
    supplement<EnvironmentPublication>(bundle.environment), bundle.station && supplement<StationPublication>(bundle.station)])
  const digests = { worldDigest: bundle.world.digest, motionDigest: bundle.motion.digest }
  const source = await openVesperMotionSource(worldBytes, motionBytes, digests)
  const world = JSON.parse(worldBytes) as WorldDocument, motion = JSON.parse(motionBytes) as MotionDocument
  const body = source.sampleTtOffsetS(0).bodies.find(({ id }) => id === bodyId)
  if (world.version !== 1 || world.revision !== bundle.world.revision || !hash.test(world.recipe_sha256) || world.planet.id !== bodyId ||
      world.star.id !== starId || world.starter.regionId !== regionId || world.starter.manifest.startingPlanetIds.join() !== bodyId || !body || body.radiusM !== source.terrain.radiusM) throw Error('World publication does not match its bundle')
  const { safe } = environmentPublication, authored = world.starter.environment
  if (safe.temperatureC !== authored.temperatureC || safe.radiation !== authored.radiation || safe.toxicity !== authored.toxicity ||
      safe.halfWidthM !== authored.safeHalfWidthM) throw Error('Environment does not match the starting zone')
  const { radiusM } = source.terrain
  return {
    bundle, source, motion, environmentPublication, stationPublication, seeds: seedsOf(worldBytes),
    world, sites: qualifiedStarterSites(world, source),
    environment: openEnvironment(environmentPublication, radiusM),
    station: stationPublication && openStation(stationPublication, { radiusM, muM3PerS2: body.muM3PerS2 }),
    flight: await openVesperFlightKernel(worldBytes, motionBytes, digests),
  }
}
/** The name of a planet's documents in records. */
export const worldReference = ({ world, motion }: WorldBundle) => ({ revision: world.revision, worldDigest: world.digest, motionDigest: motion.digest })
/** What a client may know about a planet that it does not contain. */
export function worldDefinition({ bundle: { bodyId, starId, regionId }, source, motion, world, environmentPublication, seeds }: OpenedWorld): WorldDefinition {
  const [first, second, third] = motion.axes as readonly [Vec3, Vec3, Vec3]
  return { revision: world.revision, bodyId, starId, regionId, recipe: world.recipe_sha256, radiusM: source.terrain.radiusM, landingCapM: world.terrain.landing_cap_radius_meters, ridgeFrequency: world.terrain.ridge_frequency,
    ridgePhase: Number(seeds.terrain >> 32n) / 2 ** 32, environment: environmentPublication,
    motion: { starMassKg: motion.star_mass_kg, planetMassKg: motion.planet_mass_kg, starRadiusM: motion.star_radius_meters, orbitM: motion.semi_major_axis_meters, periodS: motion.period_seconds, axes: [first, second, third] } }
}
export type OpenedWorld = Awaited<ReturnType<typeof openWorldBundle>>

/** Open every planet of a registry. They share one clock, and no two of them share a body, region, document or place. */
export async function openWorldRegistry(registry: WorldRegistry, root?: DocumentSource) {
  const { version, revision, bundles } = registry
  if (version !== 1 || !known.test(revision) || !bundles.length) throw Error('Unsupported world registry')
  const unique = (kind: string, ids: readonly string[]) => {
    if (!ids.every(id => known.test(id)) || new Set(ids).size !== ids.length) throw Error('Invalid or repeated ' + kind + ' in the world registry')
  }
  unique('body', bundles.map(({ bodyId }) => bodyId))
  unique('region', bundles.map(({ regionId }) => regionId))
  unique('document', bundles.flatMap(({ world, motion, environment, station }) => [world, motion, environment, ...station ? [station] : []].map(({ digest }) => digest)))
  const worlds = await Promise.all(bundles.map(bundle => openWorldBundle(bundle, root)))
  unique('site', worlds.flatMap(({ sites }) => sites.map(({ id }) => id)))
  unique('outcrop', worlds.flatMap(({ world }) => world.resources.outcrops.map(({ id }) => id)))
  unique('station', worlds.flatMap(({ station }) => station?.id ?? []))
  const clock = ({ source: { referenceEpoch: { day, nanos, scale } } }: OpenedWorld) => [day, nanos, scale].join()
  if (worlds.some(world => clock(world) !== clock(worlds[0]!))) throw Error('Worlds of one registry need one reference epoch')
  return { reference: registryReference(registry), worlds }
}
