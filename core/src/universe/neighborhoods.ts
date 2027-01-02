import { MongoBulkWriteError, type Db } from 'mongodb'
import { createIndex } from '../indexes'
import { shipTransaction } from '../ship/ship-custody'
import { cross, length, scale, type Vec3 } from '../world/vector'
import { UnqualifiedWorld, qualifyStartingWorld, startingWorldDocuments, type StartingWorldDocuments, type StartingWorldEvidence } from '../world/starting-world'
import { SOLAR_MOTION } from './astrometry'
import { canonicalDigest, sha256 } from './canonical'
import { AU_M, LIGHT_YEAR_M, SECTOR_M, SUN, distanceBetween, sectorCorner, sectorKey, sectorsAround, translated, type SectorCoordinates } from './coordinates'
import { galacticMotion } from './ephemeris'
import { REFERENCE_EPOCH, checkRecord, recordDigest, type CatalogRecord } from './records'
import { epochAfter, type UniverseResolver } from './spatial'

const majority = { writeConcern: shipTransaction.writeConcern }
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

/** What a region around a starting planet has to hold. The radius is where the search begins, and grows up to the other one if it has to. */
export const neighborhoodTarget = { bodies: 5000, radiusLy: 20, mostLy: 40 } as const
export interface NeighborhoodTarget { readonly bodies: number; readonly radiusLy: number; readonly mostLy: number }

/** One prepared region: the bodies nearest to its planet, each with the digest of its definition. Regions can overlap and share bodies. */
export interface Neighborhood {
  readonly schema: 1
  readonly center: string
  readonly release: string
  readonly releaseDigest: string
  readonly epoch: typeof REFERENCE_EPOCH
  /** Distance of the farthest system that belongs to it. */
  readonly radiusM: number
  readonly systems: number
  readonly kinds: Readonly<Record<string, number>>
  /** How the existence of its bodies is known. */
  readonly bases: Readonly<Record<string, number>>
  readonly bodies: readonly (readonly [id: string, digest: string])[]
}
export class NotEnoughBodies extends Error { constructor(readonly found: number, readonly wanted: number) { super(`The region holds ${found} of ${wanted} bodies`) } }

interface StoredNeighborhood { readonly _id: string; readonly digest: string; readonly neighborhood: Neighborhood; readonly preparedAt: Date }
interface StoredBody { readonly _id: string; readonly id: string; readonly systemId: string; readonly record: CatalogRecord }
export interface StoredStartingWorld extends StartingWorldDocuments {
  readonly _id: string
  readonly bodyId: string
  readonly release: string
  readonly releaseDigest: string
  /** The planet as its documents publish it. It replaces the computed one in the release that opens it. */
  readonly record: CatalogRecord
  readonly digest: string
  readonly evidence: StartingWorldEvidence & { readonly earthDistanceLy: readonly [number, number] }
  readonly neighborhood: string
  readonly preparedAt: Date
}

/** Additive and idempotent. */
export async function applyNeighborhoodIndexes(db: Db, signal?: AbortSignal) {
  signal?.throwIfAborted()
  for (const name of ['universe_neighborhoods', 'universe_refused_planets']) await db.createCollection(name)
  await createIndex(db.collection('universe_bodies'), { id: 1 }, { name: 'v1_body_id' }, signal)
  await createIndex(db.collection('universe_starting_worlds'), { bodyId: 1 }, { name: 'v1_starting_body' }, signal)
}

/** The bodies nearest to a planet at the reference epoch, whole systems first. The last system gives only as many as are missing. `published` is the center as its documents say. Aggregates, systems as such and bodies without a known place do not count. */
export async function resolveNeighborhood(resolver: UniverseResolver, center: string, target: NeighborhoodTarget = neighborhoodTarget, published?: CatalogRecord): Promise<{ readonly neighborhood: Neighborhood; readonly records: readonly CatalogRecord[] }> {
  const systemId = resolver.universe.systemOf(center) ?? (await resolver.universe.byId(center))?.systemId, motion = systemId && await resolver.motion(systemId)
  if (!motion) throw Error('Unknown center of a region: ' + center)
  const { position } = motion.galactic(REFERENCE_EPOCH)
  for (let radiusLy = target.radiusLy; ; radiusLy = Math.min(target.mostLy, radiusLy * 1.25)) {
    const { systems } = await resolver.systemsNear(position, radiusLy * LIGHT_YEAR_M, REFERENCE_EPOCH), records: CatalogRecord[] = []
    let used = 0, radiusM = 0
    for (const { id, distanceM } of systems) {
      if (records.length >= target.bodies) break
      const bodies = (await resolver.motion(id))!.records.filter(({ kind }) => kind !== 'system').map(record => record.id === published?.id ? published : record).sort((a, b) => order(a.id, b.id))
      records.push(...bodies.slice(0, target.bodies - records.length))
      used++
      radiusM = distanceM
    }
    if (records.length < target.bodies) {
      if (radiusLy >= target.mostLy) throw new NotEnoughBodies(records.length, target.bodies)
      continue
    }
    const count = (values: readonly string[]) => Object.fromEntries([...new Set(values)].sort().map(name => [name, values.filter(value => value === name).length]))
    const { release, digest: releaseDigest } = resolver.universe.release.reference, bodies = records.map(record => [record.id, recordDigest(record)] as const)
    if (new Set(bodies.map(([id]) => id)).size !== target.bodies) throw Error('A region holds a body twice')
    return { records, neighborhood: { schema: 1, center, release, releaseDigest, epoch: REFERENCE_EPOCH, radiusM, systems: used, kinds: count(records.map(({ kind }) => kind)), bases: count(records.map(({ basis }) => basis)), bodies } }
  }
}

/** Planets that may get a starting zone are like the four approved ones in size and pull. Hotter ones would contradict the approved conditions. */
export const startingPlanetRange = { radiusM: [2_700_000, 4_400_000], gravityMps2: [4.2, 6.1], warmestK: 330, earthLy: [40, 75] } as const
const G = 6.6743e-11

/** The distance from Earth in the next hundred years, with both orbits. Null if it ever leaves the allowed range. */
function earthDistance(motion: NonNullable<Awaited<ReturnType<UniverseResolver['motion']>>>, orbitM: number): readonly [number, number] | null {
  const earth = galacticMotion({ frame: 'galactocentric-v1', epoch: REFERENCE_EPOCH, position: SUN, velocityMps: SOLAR_MOTION.velocityMps, basis: 'authored', from: SOLAR_MOTION.id, errorM: null }, 'earth')
  const years = Array.from({ length: 101 }, (_, year) => { const epoch = epochAfter(REFERENCE_EPOCH, year * 31_557_600); return distanceBetween(motion.galactic(epoch).position, earth.at(epoch).position) })
  // Between two samples it moves by less than their difference, and both bodies go around their stars.
  const margin = 2 * Math.max(...years.slice(1).map((value, index) => Math.abs(value - years[index]!))) + orbitM + 1.1 * AU_M
  const range = [(Math.min(...years) - margin) / LIGHT_YEAR_M, (Math.max(...years) + margin) / LIGHT_YEAR_M] as const
  return range[0] >= startingPlanetRange.earthLy[0] && range[1] <= startingPlanetRange.earthLy[1] ? range : null
}

/** A planet of the catalog with everything that a starting zone needs, or null if it may not have one. */
export async function startingPlanet(resolver: UniverseResolver, id: string) {
  const systemId = resolver.universe.systemOf(id), motion = systemId && await resolver.motion(systemId), recipe = resolver.universe.release.recipe
  const planet = motion && motion.records.find(record => record.id === id), star = planet && motion.records.find(record => record.id === planet.parentId)
  if (!planet || !star || !recipe || planet.kind !== 'planet' || planet.basis !== 'fictional' || star.kind !== 'star' || !planet.orbit) return null
  const radiusM = planet.quantities.radiusM!.value, massKg = planet.quantities.massKg!.value, gravity = G * massKg / radiusM ** 2, within = (value: number, [low, high]: readonly [number, number]) => value >= low && value <= high
  if (!within(radiusM, startingPlanetRange.radiusM) || !within(gravity, startingPlanetRange.gravityMps2) || planet.quantities.temperatureK!.value > startingPlanetRange.warmestK) return null
  const distance = earthDistance(motion, planet.orbit.semiMajorAxisM * 2)
  if (!distance) return null
  // The published motion is a circle. It starts in the direction where the planet is at the epoch, and stays in its plane.
  const at = motion.between(id, star.id, REFERENCE_EPOCH).positionM, [across, along] = planet.orbit.axes, first = scale(at, 1 / length(at)), normal = cross(across, along), second = cross(normal, first)
  const tidy = (value: Vec3) => value.map(part => Number(part.toPrecision(12)) + 0) as unknown as Vec3, axes = [tidy(first), tidy(second), tidy(normal)] as const
  const regionId = 'starter-mw-' + sha256(id).slice(0, 16)
  return { planet, earthDistanceLy: distance, documents: await startingWorldDocuments({ regionId, bodyId: id, starId: star.id, recipeDigest: recipe.digest, terrainSeed: planet.seeds.terrain!, resourceSeed: planet.seeds.resources!, earthDistanceLy: distance,
    radiusM, massKg, orbitM: planet.orbit.semiMajorAxisM, periodS: planet.orbit.periodS, axes, starKg: star.quantities.massKg!.value, starM: star.quantities.radiusM!.value }) }
}

/** The record of a planet as its starting documents publish it. Size, mass, seeds, plane and period are those of the recipe. Its orbit is a circle there, and it does not turn. */
function publishedRecord({ rotation: _, ...planet }: CatalogRecord, { bundle, files }: StartingWorldDocuments): CatalogRecord {
  const motion = JSON.parse(files[bundle.motion.file]!) as { axes: [Vec3, Vec3, Vec3] }, { revision } = bundle.world
  return checkRecord({ ...planet, orbit: { ...planet.orbit!, eccentricity: 0, meanAnomalyRad: 0, axes: [motion.axes[0], motion.axes[1]], basis: 'authored', from: revision },
    documents: [{ kind: 'world', revision, digest: bundle.world.digest }, { kind: 'motion', revision, digest: bundle.motion.digest }, { kind: 'environment', revision: bundle.environment.revision, digest: bundle.environment.digest }] })
}

/** Sectors in the range where starting planets may be, in an order that the recipe fixes and that prefers no direction. */
export function startingSectors(recipeDigest: string): SectorCoordinates[] {
  const [nearest, farthest] = startingPlanetRange.earthLy, half = SECTOR_M / 2
  return sectorsAround(SUN, farthest * LIGHT_YEAR_M).filter(sector => {
    const distance = distanceBetween(translated(sectorCorner(sector), [half, half, half]), SUN)
    return distance > nearest * LIGHT_YEAR_M && distance < farthest * LIGHT_YEAR_M
  }).map(sector => [sha256(recipeDigest + '|' + sectorKey(sector)), sector] as const).sort(([a], [b]) => order(a, b)).map(([, sector]) => sector)
}

/** Planets that could get a starting zone, one after the other. At most one of each system, so that runs begin in different places. */
export async function* startingCandidates(resolver: UniverseResolver, known: (ids: readonly string[]) => Promise<ReadonlySet<string>>, from = 0) {
  const recipe = resolver.universe.release.recipe
  if (!recipe) return
  const sectors = startingSectors(recipe.digest)
  for (let index = from; index < sectors.length; index++) {
    for (const { id: systemId } of await resolver.universe.systems(sectors[index]!)) {
      if (!resolver.universe.systemOf(systemId)) continue
      const planets = (await resolver.motion(systemId))!.records.filter(({ kind }) => kind === 'planet').map(({ id }) => id), taken = await known(planets)
      if (taken.size) continue
      for (const id of planets) if (await startingPlanet(resolver, id)) { yield { id, sector: index }; break }
    }
  }
}

/** Writes prepared regions and starting worlds. Nothing of it is open to players, and repeating it changes nothing. */
export function neighborhoodStore(db: Db, now = () => new Date()) {
  const bodies = db.collection<StoredBody>('universe_bodies'), neighborhoods = db.collection<StoredNeighborhood>('universe_neighborhoods'), worlds = db.collection<StoredStartingWorld>('universe_starting_worlds')
  const refused = db.collection<{ readonly _id: string; readonly reason: string; readonly refusedAt: Date }>('universe_refused_planets')

  /** Store the bodies under their digests, so that regions that overlap share them. Then store the region itself, which makes it count. */
  async function saveNeighborhood({ neighborhood, records }: Awaited<ReturnType<typeof resolveNeighborhood>>) {
    const digest = canonicalDigest('neighborhood', neighborhood)
    for (let start = 0; start < records.length; start += 1000) {
      const page = records.slice(start, start + 1000).map((record, index) => ({ _id: neighborhood.bodies[start + index]![1], id: record.id, systemId: record.systemId, record }))
      try { await bodies.insertMany(page, { ordered: false, ...majority }) } catch (error) { if (!(error instanceof MongoBulkWriteError) || error.code !== 11000) throw error }
    }
    await neighborhoods.updateOne({ _id: digest }, { $setOnInsert: { digest, neighborhood, preparedAt: now() } }, { upsert: true, ...majority })
    return digest
  }
  return {
    saveNeighborhood,
    /** A stored region with every body, or an error if anything is missing or changed. */
    async openNeighborhood(digest: string) {
      const stored = await neighborhoods.findOne({ _id: digest })
      if (!stored || canonicalDigest('neighborhood', stored.neighborhood) !== digest) throw Error('Prepared region is missing or changed')
      const found = new Map<string, CatalogRecord>(), { bodies: wanted } = stored.neighborhood
      for (let start = 0; start < wanted.length; start += 1000) for (const { _id, record } of await bodies.find({ _id: { $in: wanted.slice(start, start + 1000).map(([, digest]) => digest) } }).toArray()) found.set(_id, record)
      const records = wanted.map(([id, digest]) => {
        const record = found.get(digest)
        if (record?.id !== id || recordDigest(record) !== digest) throw Error('Body of a prepared region is missing or changed: ' + id)
        return record
      })
      return { neighborhood: stored.neighborhood, records }
    },
    /** Whether a stored region and all its bodies are there, without reading every one. */
    async holds(digest: string): Promise<boolean> {
      const stored = await neighborhoods.findOne({ _id: digest })
      return stored !== null && canonicalDigest('neighborhood', stored.neighborhood) === digest &&
        await bodies.countDocuments({ _id: { $in: stored.neighborhood.bodies.map(([, body]) => body) } }) === stored.neighborhood.bodies.length
    },
    /** Which of these planets were prepared or refused before. */
    async known(ids: readonly string[]): Promise<ReadonlySet<string>> {
      const [prepared, never] = await Promise.all([worlds.find({ bodyId: { $in: [...ids] } }, { projection: { bodyId: 1 } }).toArray(), refused.find({ _id: { $in: [...ids] } }, { projection: { _id: 1 } }).toArray()])
      return new Set([...prepared.map(({ bodyId }) => bodyId), ...never.map(({ _id }) => _id)])
    },
    startingWorld: (regionId: string) => worlds.findOne({ _id: regionId }),

    /** Build, check, fly and store one starting world with its region. A planet that fails a check is remembered, so that nobody tries it again. */
    async prepareStartingWorld(resolver: UniverseResolver, id: string, { target = neighborhoodTarget, pause = async () => undefined as unknown }: { readonly target?: NeighborhoodTarget; readonly pause?: () => Promise<unknown> } = {}): Promise<StoredStartingWorld> {
      const found = await startingPlanet(resolver, id)
      if (!found) throw Error('This planet cannot have a starting zone: ' + id)
      const { documents, planet, earthDistanceLy } = found, { release, digest: releaseDigest } = resolver.universe.release.reference
      let qualified: Awaited<ReturnType<typeof qualifyStartingWorld>>
      try { qualified = await qualifyStartingWorld(documents, pause) } catch (error) {
        if (error instanceof UnqualifiedWorld) await refused.updateOne({ _id: id }, { $setOnInsert: { reason: error.message, refusedAt: now() } }, { upsert: true, ...majority })
        throw error
      }
      const { evidence } = qualified, record = publishedRecord(planet, documents), neighborhood = await saveNeighborhood(await resolveNeighborhood(resolver, id, target, record))
      const stored: StoredStartingWorld = { _id: documents.bundle.regionId, bodyId: id, release, releaseDigest, ...documents, record, digest: recordDigest(record), evidence: { ...evidence, earthDistanceLy }, neighborhood, preparedAt: now() }
      await worlds.updateOne({ _id: stored._id }, { $setOnInsert: stored }, { upsert: true, ...majority })
      const kept = (await worlds.findOne({ _id: stored._id }))!
      if (kept.digest !== stored.digest || kept.bundle.world.digest !== documents.bundle.world.digest) throw Error('Another starting world has this name: ' + stored._id)
      return kept
    },
  }
}
export type NeighborhoodStore = ReturnType<typeof neighborhoodStore>
