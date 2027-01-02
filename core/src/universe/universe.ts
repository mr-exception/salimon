import type { Db } from 'mongodb'
import { SECTOR_M, sectorCorner, sectorKey, sectorsAround, offsetBetween, type GalacticPosition, type SectorCoordinates } from './coordinates'
import { fictionalGalaxy, type FictionDefinition, type Slot } from './fiction'
import { openEphemeris, systemMotion, type EphemerisDocument, type SystemMotion } from './ephemeris'
import { readArtifact } from './imports/jobs'
import { recordDigest, type CatalogRecord } from './records'
import { openRelease, type ActiveRelease, type LayerInput } from './store'

/** One release as a whole: what its layers hold, and the recipe for everything else. Who asks, when and in what order makes no difference. */
export async function openUniverse(db: Db, reference: Pick<ActiveRelease, 'release' | 'digest'>) {
  const release = await openRelease(db, reference), definition = release.recipe && release.recipe.definition as unknown as FictionDefinition
  const galaxy = definition && fictionalGalaxy(definition), occupancy = definition?.occupancy ?? []
  if (occupancy.some(({ id, digest }) => !release.references.some(layer => layer.id === id && layer.digest === digest))) throw Error('The recipe needs a layer that is not in the release')
  const known = occupancy.map(({ id }) => id)

  const positions = async (sector: SectorCoordinates): Promise<GalacticPosition[]> => (await release.sector(sectorKey(sector), known)).flatMap(({ state }) => state ? [state.position] : [])
  /** Fictional systems of a sector next to the known ones. */
  async function slots(sector: SectorCoordinates): Promise<Slot[]> {
    if (!galaxy) return []
    const places = galaxy.places(sector)
    if (!places.length) return []
    const corner = sectorCorner(sector), margin = galaxy.separationM, near = new Map<string, SectorCoordinates>()
    // Known systems behind the border count only for places that are close to it.
    for (const { position } of places) {
      if (offsetBetween(position, corner).every(at => at > margin && at < SECTOR_M - margin)) continue
      for (const other of sectorsAround(position, margin)) if (sectorKey(other) !== sectorKey(sector)) near.set(sectorKey(other), other)
    }
    return galaxy.systems(sector, await positions(sector), (await Promise.all([...near.values()].map(positions))).flat())
  }
  async function fictional(id: string): Promise<CatalogRecord[]> {
    const place = galaxy?.locate(id), slot = place && (await slots(place.sector)).find(({ systemId }) => systemId === place.systemId)
    return slot ? galaxy!.bodies(slot) : []
  }

  async function system(systemId: string): Promise<CatalogRecord[]> {
    const stored = await release.system(systemId)
    if (stored.some(({ id }) => id === systemId)) return stored
    return (await fictional(systemId)).filter(record => record.systemId === systemId).sort((a, b) => a.id < b.id ? -1 : 1)
  }

  return {
    release,
    /** A system with all its bodies, sorted by name. Empty if there is none. */
    system,
    /** How a system and its bodies move, with the measured motion that the release has. Null if there is no such system. */
    async motion(systemId: string): Promise<SystemMotion | null> {
      const records = await system(systemId)
      if (!records.length) return null
      const references = records.flatMap(({ id }) => release.ephemerides(id))
      return systemMotion(records, await Promise.all(references.map(async ({ digest }) => openEphemeris(JSON.parse(await readArtifact(db, digest)) as EphemerisDocument))))
    },
    /** The system of a fictional body, which its name says. */
    systemOf: (id: string): string | null => galaxy?.locate(id)?.systemId ?? null,
    async byId(id: string): Promise<CatalogRecord | null> {
      return await release.byId(id) ?? (await fictional(id)).find(record => record.id === id) ?? null
    },
    /** The systems of a sector without their bodies. */
    async systems(sector: SectorCoordinates): Promise<{ readonly id: string; readonly position: GalacticPosition }[]> {
      const stored = (await release.sector(sectorKey(sector))).flatMap(({ id, state }) => state ? [{ id, position: state.position }] : []), ids = new Set(stored.map(({ id }) => id))
      return [...stored, ...(await slots(sector)).filter(({ systemId }) => !ids.has(systemId)).map(({ systemId: id, position }) => ({ id, position }))].sort((a, b) => a.id < b.id ? -1 : 1)
    },
    /** Write down whole fictional systems as they are, for a layer of a later release. */
    async materialized(layer: string, systemIds: readonly string[]): Promise<LayerInput> {
      if (!galaxy || !release.recipe) throw Error('This release has no recipe')
      const records: CatalogRecord[] = []
      for (const systemId of [...new Set(systemIds)].sort()) {
        const bodies = await fictional(systemId)
        if (!bodies.length) throw Error('No fictional system ' + systemId)
        records.push(...bodies)
      }
      return { id: layer, kind: 'published', models: [], records, sources: [{ id: galaxy.definition.evaluator, release: galaxy.definition.namespace, query: null, artifacts: [release.recipe.digest], retrievedAt: null, attribution: 'Salimon, fictional', use: 'authored' }] }
    },
    /** Whether a body that is in a layer is still the one that the recipe describes. Null if the recipe does not know it. */
    async unchanged(id: string): Promise<boolean | null> {
      const [stored, made] = await Promise.all([release.byId(id), fictional(id)]), other = made.find(record => record.id === id)
      return stored && other ? recordDigest(stored) === recordDigest(other) : null
    },
  }
}
export type Universe = Awaited<ReturnType<typeof openUniverse>>
