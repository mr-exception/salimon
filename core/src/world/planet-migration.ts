import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { shipTransaction } from '../ship/ship-custody'
import { approvedWorlds, publishedWorlds } from './catalog'
import { registryReference, worldReference, type WorldRegistry } from './registry'

interface OwnerRecord {
  readonly _id: 'universe'
  readonly timeline: string
  readonly owner: string | null
  readonly fence: number
  readonly expiresAt: Date
}

/** The first publication of a registry with one world is that world itself, as every database from before registries says. */
const identityOf = (registry: WorldRegistry) => registry.bundles.length === 1 ? worldReference(registry.bundles[0]!) : registryReference(registry)
const owners = (db: Db) => db.collection<OwnerRecord>('simulation_metadata')

/** The one read that it takes, so that the database of any owner of a connection will do. */
interface Readable { collection(name: string): { findOne(filter: object): Promise<unknown> } }

/** The planets that a database was set up for. A new one begins with the published planet. */
export async function databaseWorlds(db: Readable, known: readonly WorldRegistry[] = [publishedWorlds, approvedWorlds]): Promise<WorldRegistry> {
  const owner = await db.collection('simulation_metadata').findOne({ _id: 'universe' }) as OwnerRecord | null
  if (!owner) return known[0]!
  const [identity] = JSON.parse(owner.timeline) as [unknown]
  const registry = known.find(registry => isDeepStrictEqual(identity, identityOf(registry)))
  if (!registry) throw Error('Database belongs to an unsupported world publication')
  return registry
}

/** Collections that say that somebody began on a planet, with the field that names its region. */
const begun = [['characters', 'frame.regionId'], ['ship_custody', 'regionId'], ['stasis_pods', 'frame.regionId'], ['wreck_custody', 'regionId'], ['character_loot_outcomes', 'frame.regionId']] as const

/** Move a stopped universe to another registry. Both have to hold the same first planet, which keeps every record, checkpoint,
 * sequence and receipt: only the name of the timeline changes. Planets that are added have no records, so their regions begin
 * empty at the next start. Planets go only while nobody has begun on them, together with what their empty regions had saved. */
export async function movePlanets(db: Db, from: WorldRegistry, to: WorldRegistry): Promise<'fresh' | 'current' | 'migrated'> {
  const named = new Map(to.bundles.map(bundle => [bundle.regionId, bundle])), old = new Map(from.bundles.map(bundle => [bundle.regionId, bundle]))
  if (from.bundles[0]!.regionId !== to.bundles[0]!.regionId || from.bundles.some(bundle => named.has(bundle.regionId) && !isDeepStrictEqual(named.get(bundle.regionId), bundle))) {
    throw Error('The registries disagree about a planet')
  }
  const added = [...named.keys()].filter(regionId => !old.has(regionId)), removed = [...old.keys()].filter(regionId => !named.has(regionId))

  async function move(session: ClientSession) {
    const owner = await owners(db).findOne({ _id: 'universe' }, { session })
    if (!owner) return 'fresh'
    const [identity, epoch] = JSON.parse(owner.timeline) as [unknown, unknown]
    if (isDeepStrictEqual(identity, identityOf(to))) return 'current'
    if (!isDeepStrictEqual(identity, identityOf(from))) throw Error('Database belongs to an unsupported world publication')
    // Take the fence so that no owner of the old registry can write again.
    const claimed = await owners(db).updateOne({ _id: 'universe', timeline: owner.timeline, fence: owner.fence, $expr: { $lte: ['$expiresAt', '$$NOW'] } },
      { $set: { fence: owner.fence + 1, owner: null, expiresAt: new Date(0), timeline: JSON.stringify([identityOf(to), epoch]) } }, { session })
    if (claimed.matchedCount !== 1) throw Error('Stop the running gameplay owner before changing its planets')

    for (const regionId of [...added, ...removed]) {
      for (const [name, field] of begun) {
        if (await db.collection(name).findOne({ [field]: regionId }, { session, projection: { _id: 1 } })) {
          throw Error(`Somebody has already begun on a planet that would ${removed.includes(regionId) ? 'go' : 'be new'}. Restore the backup instead`)
        }
      }
    }
    for (const { bodyId } of removed.map(regionId => old.get(regionId)!)) {
      // A site stays reserved after everything else of its run is gone.
      const prefix = JSON.stringify(['canonical', bodyId]).slice(0, -1) + ','
      if (await db.collection<{ _id: string }>('starter_site_reservations').findOne({ _id: { $gte: prefix, $lt: prefix + '\uffff' } }, { session })) {
        throw Error('Somebody has already begun on a planet that would go. Restore the backup instead')
      }
    }
    // An old empty region would have to catch up with all the time without it, so nothing of it stays.
    const regions = { $in: removed }
    for (const name of ['simulation_checkpoint_heads', 'simulation_critical_sequences', 'simulation_publication_heads']) {
      await db.collection<{ _id: string }>(name).deleteMany({ _id: regions }, { session })
    }
    for (const name of ['simulation_checkpoint_manifests', 'simulation_critical_events']) await db.collection(name).deleteMany({ regionId: regions }, { session })
    return 'migrated'
  }
  return db.client.withSession(session => session.withTransaction(() => move(session), shipTransaction))
}

/** Add the three approved new planets to a stopped universe of the current publication. Players do not reach them by that. */
export const addPlanets = (db: Db) => movePlanets(db, publishedWorlds, approvedWorlds)
/** Take them away again. */
export const removePlanets = (db: Db) => movePlanets(db, approvedWorlds, publishedWorlds)
