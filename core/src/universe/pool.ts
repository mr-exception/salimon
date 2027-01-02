import { randomInt } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { MongoServerError, type ClientSession, type Db } from 'mongodb'
import { starterSiteKeys } from '../characters/canonical-starter-allocation'
import { canonicalStarterSiteKey } from '../characters/provisioning'
import { createIndex } from '../indexes'
import { shipTransaction } from '../ship/ship-custody'
import type { WorldPublicationReference } from '../world/catalog'
import { worldReference, type OpenedWorld } from '../world/registry'

const majority = { writeConcern: shipTransaction.writeConcern }

/** How many starts wait for players. `open` ones are in regions that run, so a new run can take them at once. `prepared` ones are on planets that
 * nobody opened yet, so they never count as open. `concurrent` is how many planets are prepared at the same time. */
export interface PoolSettings { readonly open: number; readonly prepared: number; readonly concurrent: number }
export const poolSettings: PoolSettings = { open: 10, prepared: 0, concurrent: 1 }

/** One start that is or was ready: one site of one planet, with everything that it was checked against. Its name is the one of the site's lifelong
 * reservation, so no site can be there twice. A claimed one stays as it is for good. */
export interface StarterPlace {
  readonly _id: string
  readonly bodyId: string
  readonly regionId: string
  readonly siteId: string
  readonly place: 'open' | 'prepared'
  readonly state: 'ready' | 'claimed' | 'invalid'
  /** The documents of the planet. */
  readonly publication: WorldPublicationReference
  /** The prepared region around it and the release that it was last checked with. Null on planets that run without a complete catalog. */
  readonly catalog: { readonly neighborhood: string; readonly releaseDigest: string } | null
  readonly revision: number
  readonly readyAt: Date
  readonly checkedAt: Date
  /** Why it is not ready. */
  readonly reason: PlaceReason | null
  readonly claim: { readonly runId: string; readonly shipId: string; readonly at: Date } | null
}
/** `reserved`: somebody began there before. `publication` and `catalog`: what it was checked against is gone or has changed. `unavailable`: something
 * stands there or the supplies are gone. `closed`: its region does not run. */
export type PlaceReason = 'reserved' | 'publication' | 'catalog' | 'unavailable' | 'closed'

export const places = (db: Db) => db.collection<StarterPlace>('universe_starter_places')
/** The number of open starts that Core keeps, for reports. */
export const poolTargets = (db: Db) => db.collection<{ readonly _id: 'open'; readonly target: number; readonly regions: readonly string[]; readonly updatedAt: Date }>('universe_starter_targets')
export const isReserved = async (db: Db, { bodyId, regionId, siteId }: Pick<StarterPlace, 'bodyId' | 'regionId' | 'siteId'>, session?: ClientSession) =>
  await db.collection<{ _id: string }>('starter_site_reservations').findOne({ _id: { $in: starterSiteKeys(bodyId, regionId, siteId) } }, { projection: { _id: 1 }, ...(session && { session }) }) !== null

/** Additive and idempotent. */
export async function applyPoolIndexes(db: Db, signal?: AbortSignal) {
  for (const name of ['universe_starter_preparer', 'universe_starter_targets']) {
    signal?.throwIfAborted()
    await db.createCollection(name)
  }
  await createIndex(places(db), { place: 1, state: 1, regionId: 1 }, { name: 'v1_pool_state' }, signal)
  await createIndex(db.collection('universe_starter_preparations'), { state: 1, nextAttemptAt: 1 }, { name: 'v1_preparation_due' }, signal)
}

/** Put a site into the pool as ready. False if it is there already or somebody else was faster. */
export async function publishPlace(db: Db, site: Pick<StarterPlace, 'bodyId' | 'regionId' | 'siteId' | 'place' | 'publication' | 'catalog'>, before: StarterPlace | undefined, now: Date, session?: ClientSession) {
  const ready = { ...site, state: 'ready' as const, readyAt: now, checkedAt: now, reason: null, claim: null }
  if (before) return (await places(db).updateOne({ _id: before._id, state: 'invalid', revision: before.revision }, { $set: ready, $inc: { revision: 1 } }, session ? { session } : majority)).modifiedCount === 1
  try {
    await places(db).insertOne({ _id: canonicalStarterSiteKey(site.bodyId, site.siteId), ...ready, revision: 0 }, session ? { session } : majority)
    return true
  } catch (error) {
    if (session || !(error instanceof MongoServerError) || error.code !== 11000) throw error
    return false
  }
}
/** Take a start out of the pool, unless a run has it. */
export async function invalidatePlace(db: Db, { _id, revision }: Pick<StarterPlace, '_id' | 'revision'>, reason: PlaceReason, now: Date, session?: ClientSession) {
  return (await places(db).updateOne({ _id, revision, state: 'ready' }, { $set: { state: 'invalid', reason, checkedAt: now }, $inc: { revision: 1 } }, session ? { session } : majority)).modifiedCount === 1
}
/** Give a ready start to a run, in the transaction that creates the run and reserves the site. */
export async function claimPlace(db: Db, { _id, revision }: Pick<StarterPlace, '_id' | 'revision'>, claim: NonNullable<StarterPlace['claim']>, session: ClientSession) {
  if (!session.inTransaction()) throw Error('Claiming a start requires a transaction')
  const { modifiedCount } = await places(db).updateOne({ _id, revision, state: 'ready', place: 'open' }, { $set: { state: 'claimed', claim, checkedAt: claim.at }, $inc: { revision: 1 } }, { session })
  if (modifiedCount !== 1) throw Error('This start is no longer ready')
}
/** Ready starts of a running region in an order that nobody can foresee. */
export async function readyPlaces(db: Db, regionId: string, session?: ClientSession) {
  const found = await places(db).find({ place: 'open', state: 'ready', regionId }, session ? { session } : {}).toArray()
  for (let index = found.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [found[index], found[other]] = [found[other]!, found[index]!]
  }
  return found
}

/** A start that could not be used goes back to the end of the queue for this long. */
const retryMs = 60_000
export interface OpenPoolOptions {
  readonly target?: number
  /** Whether the supplies near a site still suffice. */
  readonly supplied: (world: OpenedWorld, siteId: string) => Promise<boolean>
  readonly now?: () => Date
}

/** The starts in the regions that run. Filling it takes a few short queries and no generation, because these planets were checked when Core opened them.
 * It is the business of the one process that runs the universe. */
export function openPool(db: Db, worlds: readonly OpenedWorld[], startingRegions: readonly string[], { target = poolSettings.open, supplied, now = () => new Date() }: OpenPoolOptions) {
  const all = places(db)
  const open = () => new Map(worlds.filter(({ bundle }) => startingRegions.includes(bundle.regionId)).map(world => [world.bundle.regionId, world]))
  let running: Promise<number> | undefined, again = false

  /** After a start: take out what this process does not serve, and adopt prepared starts of planets that run now. */
  async function reconcile() {
    const starting = open()
    await poolTargets(db).updateOne({ _id: 'open' }, { $set: { target, regions: [...starting.keys()], updatedAt: now() } }, { upsert: true, ...majority })
    await all.updateMany({ place: 'prepared', regionId: { $in: worlds.map(({ bundle }) => bundle.regionId) } }, { $set: { place: 'open' }, $inc: { revision: 1 } }, majority)
    for (const place of await all.find({ place: 'open', state: 'ready' }).toArray()) {
      const world = starting.get(place.regionId)
      const reason = !world ? 'closed' : !isDeepStrictEqual(place.publication, worldReference(world.bundle)) || !world.sites.some(({ id }) => id === place.siteId) ? 'publication' : await isReserved(db, place) ? 'reserved' : null
      if (reason) await invalidatePlace(db, place, reason, now())
    }
    return refill()
  }

  /** Bring every open region to its share of the target. Used sites never return. */
  async function fill() {
    const starting = open(), regionIds = [...starting.keys()], known = new Map((await all.find({ regionId: { $in: regionIds } }).toArray()).map(place => [place._id, place]))
    const ready = new Map(regionIds.map(regionId => [regionId, 0])), at = now(), waiting = new Map<string, { readonly siteId: string; readonly before?: StarterPlace }[]>()
    for (const { state, regionId } of known.values()) if (state === 'ready') ready.set(regionId, ready.get(regionId)! + 1)
    for (const [regionId, { bundle: { bodyId }, sites }] of starting) {
      const fresh: { siteId: string; before?: StarterPlace }[] = [], tried: { siteId: string; before: StarterPlace }[] = []
      for (const { id: siteId } of sites) {
        const before = known.get(canonicalStarterSiteKey(bodyId, siteId))
        if (!before) fresh.splice(randomInt(fresh.length + 1), 0, { siteId })
        else if (before.state === 'invalid' && before.reason !== 'reserved' && (before.reason !== 'unavailable' || at.getTime() - before.checkedAt.getTime() >= retryMs)) tried.push({ siteId, before })
      }
      waiting.set(regionId, [...fresh, ...tried.sort((a, b) => a.before.checkedAt.getTime() - b.before.checkedAt.getTime())])
    }
    let total = [...ready.values()].reduce((sum, count) => sum + count, 0)
    while (total < target) {
      const next = regionIds.filter(regionId => waiting.get(regionId)!.length).sort((a, b) => ready.get(a)! - ready.get(b)!)[0]
      if (next === undefined) break
      const { siteId, before } = waiting.get(next)!.shift()!, world = starting.get(next)!, site = { bodyId: world.bundle.bodyId, regionId: next, siteId, place: 'open' as const, publication: worldReference(world.bundle), catalog: before?.catalog ?? null }
      if (await isReserved(db, site)) continue
      if (!await supplied(world, siteId)) {
        if (before) await all.updateOne({ _id: before._id, revision: before.revision, state: 'invalid' }, { $set: { reason: 'unavailable', checkedAt: at }, $inc: { revision: 1 } }, majority)
        continue
      }
      if (await publishPlace(db, site, before, at)) { ready.set(next, ready.get(next)! + 1); total++ }
    }
    return total
  }
  /** One at a time. A call during a run asks for one more. Gives the number of ready starts. */
  function refill(): Promise<number> {
    if (running) { again = true; return running }
    return running = (async () => {
      try {
        let total: number
        do { again = false; total = await fill() } while (again)
        return total
      } finally { running = undefined }
    })()
  }
  return { reconcile, refill, settled: async () => { await running?.catch(() => undefined) },
    /** Take out starts that could not be used when somebody wanted them. */
    async refused(places: readonly StarterPlace[]) {
      for (const place of places) await invalidatePlace(db, place, await isReserved(db, place) ? 'reserved' : 'unavailable', now())
    } }
}
export type OpenPool = ReturnType<typeof openPool>
