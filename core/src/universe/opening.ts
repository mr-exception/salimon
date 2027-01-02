import type { Db } from 'mongodb'
import { approvedWorlds, publishedWorlds } from '../world/catalog'
import { databaseWorlds, movePlanets } from '../world/planet-migration'
import { openWorldBundle, openWorldRegistry, worldReference } from '../world/registry'
import { databaseDocuments, registryOf, storeRegistry } from '../world/stored-worlds'
import { isDeepStrictEqual } from 'node:util'
import { sha256 } from './canonical'
import { neighborhoodStore } from './neighborhoods'
import { isReserved, places } from './pool'
import { activeRelease, universePublisher } from './store'
import { openUniverse } from './universe'

const known = [publishedWorlds, approvedWorlds]
/** Layers with the systems of opened planets. Each opening writes one with all of them, so a release never has two. */
const openedLayer = 'opened-'

/** Open one prepared planet, so that Core runs it from its next start. Only an owner decides this, and Core has to be stopped. Every step can be repeated,
 * and the one that counts is the last move, which takes the fence. Where new runs begin stays a setting of its own. */
export async function openPlanet(db: Db, regionId: string, now = () => new Date()): Promise<'current' | 'migrated'> {
  const from = await databaseWorlds(db)
  if (from.bundles.some(bundle => bundle.regionId === regionId)) return 'current'
  const place = await places(db).findOne({ regionId, place: 'prepared', state: 'ready' }), stored = place && await neighborhoodStore(db).startingWorld(regionId)
  if (!place || !stored) throw Error('This planet is not prepared: ' + regionId)
  if (!isDeepStrictEqual(worldReference(stored.bundle), place.publication) || await isReserved(db, place)) throw Error('The prepared planet has changed')
  await openWorldBundle(stored.bundle, async file => stored.files[file] ?? Promise.reject(Error('Missing publication ' + file)))

  const to = registryOf([...from.bundles, stored.bundle], known)
  await storeRegistry(db, to, stored.files, now())
  // This also finds two planets that share a name of a site, body or document.
  await openWorldRegistry(to, databaseDocuments(db))

  // The catalog gets the planet as its documents say, together with everything that was opened before.
  const active = (await activeRelease(db))!, universe = await openUniverse(db, active), publisher = universePublisher(db, now), { manifest } = (await db.collection<{ _id: string; manifest: Parameters<typeof publisher.publish>[0] }>('universe_releases').findOne({ _id: active.release }))!
  const systemId = (await universe.byId(stored.bodyId))?.systemId
  if (!systemId) throw Error('The active catalog does not have the planet ' + stored.bodyId)
  const before = manifest.layers.map(({ id }) => id).filter(id => id.startsWith(openedLayer)), systems = new Set<string>([...await db.collection('universe_records').distinct('systemId', { layer: { $in: before } }), systemId])
  const records = (await Promise.all([...systems].map(id => universe.system(id)))).flat().map(record => record.id === stored.bodyId ? stored.record : record)
  const layerId = openedLayer + sha256([...systems].sort().join()).slice(0, 24)
  const layer = await publisher.stageLayer({ id: layerId, kind: 'published', models: [], records,
    sources: [{ id: 'salimon-opened-planets', release: 'v1', query: null, artifacts: [], retrievedAt: null, attribution: 'Salimon, fictional', use: 'authored' }] })
  const release = { ...manifest, layers: [...manifest.layers.filter(({ id }) => !id.startsWith(openedLayer)), layer] }, id = 'universe-' + sha256(JSON.stringify([release.layers, release.recipe?.digest])).slice(0, 24)
  await publisher.publish({ ...release, id })
  const outcome = await movePlanets(db, from, to)
  if (outcome === 'fresh') throw Error('Start Core once before you open more planets')
  await publisher.activate(id, active.release)
  return outcome
}

/** Take an opened planet away again, while nobody has begun there. The catalog and the documents stay. */
export async function closePlanet(db: Db, regionId: string) {
  const from = await databaseWorlds(db)
  if (approvedWorlds.bundles.some(bundle => bundle.regionId === regionId)) throw Error('This command only closes planets that were prepared')
  if (!from.bundles.some(bundle => bundle.regionId === regionId)) return 'current' as const
  const to = registryOf(from.bundles.filter(bundle => bundle.regionId !== regionId), known)
  if (!known.includes(to)) await storeRegistry(db, to, {}, new Date())
  return movePlanets(db, from, to)
}
