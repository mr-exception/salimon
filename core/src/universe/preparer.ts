import { randomUUID } from 'node:crypto'
import { setImmediate as breathe, setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { errorCategory } from '../diagnostics'
import { shipTransaction } from '../ship/ship-custody'
import { openWorldBundle, worldReference } from '../world/registry'
import { UnqualifiedWorld } from '../world/starting-world'
import { NotEnoughBodies, neighborhoodStore, neighborhoodTarget, resolveNeighborhood, startingCandidates, startingPlanet, type NeighborhoodTarget, type StoredStartingWorld } from './neighborhoods'
import { invalidatePlace, isReserved, places, publishPlace, type PlaceReason, type PoolSettings } from './pool'
import { universeResolver, type UniverseResolver } from './spatial'
import { activeRelease, type ActiveRelease } from './store'
import { openUniverse } from './universe'

const majority = { writeConcern: shipTransaction.writeConcern }
/** `leaseMs` is longer than the longest step that does not pause. */
export const preparerLimits = { leaseMs: 60_000, pollMs: 15_000, attempts: 8, firstDelayMs: 5_000, longestDelayMs: 60 * 60_000 } as const

/** The preparation of one planet. It keeps its entry for good, so nobody tries the same one twice by mistake. */
export interface Preparation {
  readonly _id: string
  readonly state: 'preparing' | 'waiting' | 'ready' | 'failed'
  /** The preparer that works on it. Another one takes over what it left. */
  readonly fence: number
  readonly attempts: number
  readonly nextAttemptAt: Date
  readonly reason: string | null
  readonly releaseDigest: string
  readonly startedAt: Date
  readonly finishedAt: Date | null
  readonly durationMs: number | null
}
/** The one preparer of a database. Everything that it writes counts only while it holds this. */
export interface PreparerRecord {
  readonly _id: 'preparer'
  readonly owner: string | null
  readonly fence: number
  readonly expiresAt: Date
  /** `no-recipe`: the active release describes no fictional planets. `exhausted`: no candidate is left. */
  readonly status: 'starting' | 'preparing' | 'full' | 'no-recipe' | 'exhausted' | 'failing' | 'stopped'
  readonly target: number
  readonly releaseDigest: string | null
  /** Where the search for candidates goes on. */
  readonly search: { readonly recipe: string; readonly sector: number } | null
  readonly lastReadyAt: Date | null
  readonly lastFailure: { readonly category: string; readonly at: Date } | null
  /** What its caches did since it opened the release. */
  readonly cache?: { readonly sectors: CacheCounts; readonly systems: CacheCounts } | null
  readonly updatedAt: Date
}
type CacheCounts = ReturnType<UniverseResolver['counts']>['sectors']
export const preparerRecords = (db: Db) => db.collection<PreparerRecord>('universe_starter_preparer')
export const preparations = (db: Db) => db.collection<Preparation>('universe_starter_preparations')
export class LostPreparer extends Error { constructor() { super('Another preparer has taken over') } }

/** Points at which tests let a preparer fail. */
export type PreparerStep = 'claimed' | 'reconciled' | 'chosen' | 'stored' | 'published'
export interface PreparerOptions extends Pick<PoolSettings, 'prepared' | 'concurrent'> {
  readonly region?: NeighborhoodTarget
  readonly limits?: { readonly [Name in keyof typeof preparerLimits]: number }
  readonly now?: () => Date
  readonly step?: (step: PreparerStep, bodyId?: string) => Promise<unknown> | void
}

/** Keeps starts ready on planets that nobody has opened. It runs beside the game and never in it: it only reads the catalog, and no provider is asked. */
export function starterPreparer(db: Db, { prepared: target, concurrent, region = neighborhoodTarget, limits = preparerLimits, now = () => new Date(), step = () => undefined }: PreparerOptions) {
  const owners = preparerRecords(db), jobs = preparations(db), store = neighborhoodStore(db, now), owner = randomUUID()
  let fence = 0, opened: { readonly active: ActiveRelease; readonly resolver: UniverseResolver } | undefined

  /** Take over when nobody holds it. The time is the one of the database, so the clocks of two hosts do not matter. */
  async function claim(): Promise<boolean> {
    await owners.updateOne({ _id: 'preparer' }, { $setOnInsert: { owner: null, fence: 0, expiresAt: new Date(0), status: 'stopped', target, releaseDigest: null, search: null, lastReadyAt: null, lastFailure: null, updatedAt: now() } }, { upsert: true, ...majority })
    const taken = await owners.findOneAndUpdate({ _id: 'preparer', $expr: { $lte: ['$expiresAt', '$$NOW'] } },
      [{ $set: { owner, fence: { $add: ['$fence', 1] }, expiresAt: { $add: ['$$NOW', limits.leaseMs] }, status: 'starting', target, updatedAt: '$$NOW' } }], { returnDocument: 'after', ...majority })
    if (!taken) return false
    fence = taken.fence
    await step('claimed')
    return true
  }
  async function renew(set: Partial<PreparerRecord> = {}, session?: ClientSession) {
    const fields = Object.fromEntries(Object.entries(set).map(([name, value]) => [name, { $literal: value }]))
    const { matchedCount } = await owners.updateOne({ _id: 'preparer', owner, fence, $expr: { $gt: ['$expiresAt', '$$NOW'] } },
      [{ $set: { ...fields, expiresAt: { $add: ['$$NOW', limits.leaseMs] }, updatedAt: '$$NOW' } }], session ? { session } : majority)
    if (matchedCount !== 1) throw new LostPreparer()
  }
  /** Writes that belong together, and only while this preparer is the one. */
  const fenced = <Result>(write: (session: ClientSession) => Promise<Result>, set?: Partial<PreparerRecord>) =>
    db.client.withSession(session => session.withTransaction(async () => { await renew(set, session); return write(session) }, shipTransaction))

  /** The active release with its caches, opened again only when it changes. Null without a recipe. */
  async function universe() {
    const active = await activeRelease(db)
    if (!active) return null
    if (opened?.active.digest !== active.digest) opened = { active, resolver: universeResolver(await openUniverse(db, active)) }
    return opened.resolver.universe.release.recipe ? opened : null
  }

  /** Whether a prepared start still is what it was when it became ready. */
  async function fault(place: { readonly bodyId: string; readonly regionId: string; readonly siteId: string; readonly publication: object; readonly catalog: { readonly neighborhood: string; readonly releaseDigest: string } | null }): Promise<PlaceReason | null> {
    if (await isReserved(db, place)) return 'reserved'
    const stored = await store.startingWorld(place.regionId)
    try {
      if (!stored || !isDeepStrictEqual(worldReference(stored.bundle), place.publication) || !(await openStored(stored)).sites.some(({ id }) => id === place.siteId)) return 'publication'
    } catch { return 'publication' }
    if (!place.catalog || !await store.holds(place.catalog.neighborhood)) return 'catalog'
    const current = await universe()
    if (!current || current.active.digest === place.catalog.releaseDigest) return null
    // Another release is active. The planet has to come out of it just as it was.
    const found = await startingPlanet(current.resolver, place.bodyId)
    return found && isDeepStrictEqual(found.documents.bundle, stored.bundle) ? null : 'catalog'
  }
  const openStored = ({ bundle, files }: StoredStartingWorld) => openWorldBundle(bundle, async file => files[file] ?? Promise.reject(Error('Missing publication ' + file)))

  /** Trust nothing from before: check every prepared start again, and put aside what another preparer left half done. */
  async function reconcile() {
    await fenced(session => jobs.updateMany({ state: 'preparing', fence: { $ne: fence } }, { $set: { state: 'waiting', nextAttemptAt: now(), reason: 'interrupted' } }, { session }))
    const release = (await activeRelease(db))?.digest ?? null
    for (const place of await places(db).find({ place: 'prepared', state: 'ready' }).toArray()) {
      const reason = await fault(place), current = await universe()
      await fenced(async session => {
        if (reason) {
          if (await invalidatePlace(db, place, reason, now(), session)) await jobs.updateOne({ _id: place.bodyId }, { $set: { state: 'failed', reason, finishedAt: now() } }, { session })
        } else await places(db).updateOne({ _id: place._id, revision: place.revision, state: 'ready' }, { $set: { checkedAt: now(), ...(current && { 'catalog.releaseDigest': current.active.digest }) } }, { session })
      })
    }
    await renew({ releaseDigest: release })
    await step('reconciled')
  }

  /** Give the planets that run their region as well, as far as the release knows them. */
  async function surround({ active, resolver }: NonNullable<typeof opened>, done: Set<string>) {
    for (const bodyId of await places(db).distinct('bodyId', { place: 'open', state: 'ready', 'catalog.releaseDigest': { $ne: active.digest } })) {
      if (done.has(bodyId + active.digest)) continue
      done.add(bodyId + active.digest)
      let neighborhood: string
      try { neighborhood = await store.saveNeighborhood(await resolveNeighborhood(resolver, bodyId, region)) } catch (error) {
        if (error instanceof NotEnoughBodies) continue
        throw error
      }
      // It changes nothing that a claim looks at, so the revision stays.
      await fenced(session => places(db).updateMany({ bodyId, place: 'open', state: 'ready' }, { $set: { catalog: { neighborhood, releaseDigest: active.digest } } }, { session }))
    }
  }

  let searching: { readonly key: string; readonly candidates: AsyncGenerator<{ id: string; sector: number }> } | undefined
  /** The next planet to prepare: one whose turn has come again, or one that nobody tried. */
  async function choose({ active, resolver }: NonNullable<typeof opened>): Promise<Preparation | null> {
    const at = now(), begin = { state: 'preparing' as const, fence, startedAt: at, releaseDigest: active.digest, finishedAt: null, durationMs: null }
    const due = await jobs.findOne({ state: 'waiting', nextAttemptAt: { $lte: at } }, { sort: { nextAttemptAt: 1 } })
    if (due) {
      const again = await fenced(session => jobs.findOneAndUpdate({ _id: due._id, state: 'waiting' }, { $set: begin }, { session, returnDocument: 'after' }))
      if (again) return again
    }
    const recipe = resolver.universe.release.recipe!.digest
    if (searching?.key !== active.digest) {
      const search = (await owners.findOne({ _id: 'preparer' }))?.search
      searching = { key: active.digest, candidates: startingCandidates(resolver, async ids => {
        const [known, tried] = await Promise.all([store.known(ids), jobs.find({ _id: { $in: [...ids] } }, { projection: { _id: 1 } }).toArray()])
        return new Set([...known, ...tried.map(({ _id }) => _id)])
      }, search?.recipe === recipe ? search.sector : 0) }
    }
    const { value } = await searching.candidates.next()
    if (!value) return null
    const job: Preparation = { _id: value.id, attempts: 0, nextAttemptAt: at, reason: null, ...begin }
    await fenced(session => jobs.insertOne(job, { session }), { search: { recipe, sector: value.sector } })
    return job
  }

  /** One planet from its records to a ready start. Every step can be repeated, and only the last one counts. */
  async function prepare(job: Preparation, resolver: UniverseResolver): Promise<'ready' | 'failed' | 'waiting'> {
    const began = performance.now(), { _id: bodyId } = job
    try {
      await step('chosen', bodyId)
      const stored = await store.prepareStartingWorld(resolver, bodyId, { target: region, pause: breathe }), world = await openStored(stored)
      await step('stored', bodyId)
      const site = { bodyId, regionId: stored._id, siteId: world.sites[0]!.id, place: 'prepared' as const, publication: worldReference(stored.bundle), catalog: { neighborhood: stored.neighborhood, releaseDigest: resolver.universe.release.reference.digest } }
      await fenced(async session => {
        if (await isReserved(db, site, session)) throw new UnqualifiedWorld('Somebody began there before')
        const before = await places(db).findOne({ bodyId, siteId: site.siteId }, { session })
        if (before?.state !== 'ready' && !(before?.state !== 'claimed' && await publishPlace(db, site, before ?? undefined, now(), session))) throw Error('This start changed meanwhile')
        await jobs.updateOne({ _id: bodyId, fence }, { $set: { state: 'ready', reason: null, finishedAt: now(), durationMs: Math.round(performance.now() - began) } }, { session })
      }, { lastReadyAt: now() })
      await step('published', bodyId)
      return 'ready'
    } catch (error) {
      if (error instanceof LostPreparer) throw error
      const attempts = job.attempts + 1, never = error instanceof UnqualifiedWorld || error instanceof NotEnoughBodies || attempts >= limits.attempts, at = now()
      // The reason is a fixed word or a message that Core wrote itself.
      const reason = error instanceof UnqualifiedWorld || error instanceof NotEnoughBodies ? error.message : errorCategory(error)
      await fenced(session => jobs.updateOne({ _id: bodyId, fence, state: 'preparing' }, { $set: { state: never ? 'failed' : 'waiting', attempts, reason, finishedAt: at,
        nextAttemptAt: new Date(at.getTime() + Math.min(limits.firstDelayMs * 2 ** (attempts - 1), limits.longestDelayMs)) } }, { session }), { lastFailure: { category: reason, at } })
      return never ? 'failed' : 'waiting'
    }
  }

  /** Bring the number of ready starts to the target, as far as it goes now. */
  async function fill(signal?: AbortSignal): Promise<PreparerRecord['status']> {
    const current = await universe()
    if (!current) return 'no-recipe'
    await surround(current, surrounded)
    // A planet that waits for another try keeps its turn, so that a disturbance does not use up one candidate after the other.
    const [ready, waiting] = await Promise.all([places(db).countDocuments({ place: 'prepared', state: 'ready' }), jobs.countDocuments({ state: 'waiting', nextAttemptAt: { $gt: now() } })])
    let missing = target - ready - waiting, exhausted = false
    if (missing > 0) await renew({ status: 'preparing' })
    // Several at once share the one thread and its connections.
    let choosing: Promise<unknown> = Promise.resolve()
    const slots = await Promise.allSettled(Array.from({ length: Math.min(concurrent, Math.max(missing, 0)) }, async () => {
      while (missing > 0 && !exhausted && !signal?.aborted) {
        missing--
        const next = choosing.then(() => choose(current))
        choosing = next.catch(() => undefined)
        const job = await next
        if (!job) { exhausted = true; return }
        const end = await prepare(job, current.resolver)
        if (end === 'failed') missing++
      }
    }))
    const broken = slots.find(({ status }) => status === 'rejected')
    if (broken) throw (broken as PromiseRejectedResult).reason
    return exhausted ? 'exhausted' : await places(db).countDocuments({ place: 'prepared', state: 'ready' }) < target ? 'preparing' : 'full'
  }
  const surrounded = new Set<string>()

  return {
    claim, reconcile, fill, renew,
    fence: () => fence,
    /** Work until the signal ends. Any error puts it back to the beginning after a while, because nothing in memory counts. */
    async run(signal: AbortSignal, failed: (error: unknown) => void = () => undefined) {
      const wait = (ms: number) => delay(ms, undefined, { signal }).catch(() => undefined)
      while (!signal.aborted) {
        let beat: NodeJS.Timeout | undefined
        try {
          if (!await claim()) { await wait(limits.pollMs); continue }
          beat = setInterval(() => { renew().catch(() => undefined) }, limits.leaseMs / 4)
          beat.unref()
          let checked: string | undefined
          while (!signal.aborted) {
            const release = (await activeRelease(db))?.digest ?? 'none'
            if (checked !== release) { await reconcile(); checked = release }
            await renew({ status: await fill(signal), cache: opened?.resolver.counts() ?? null })
            await wait(limits.pollMs)
          }
          // A successor does not have to wait for the lease.
          await owners.updateOne({ _id: 'preparer', owner, fence }, { $set: { owner: null, expiresAt: new Date(0), status: 'stopped', updatedAt: now() } }, majority)
        } catch (error) {
          failed(error)
          searching = undefined
          await owners.updateOne({ _id: 'preparer', owner, fence }, { $set: { owner: null, expiresAt: new Date(0), status: 'failing', lastFailure: { category: errorCategory(error), at: now() }, updatedAt: now() } }, majority).catch(() => undefined)
          await wait(limits.pollMs)
        } finally { clearInterval(beat) }
      }
    },
  }
}

/** What the pool holds right now. Numbers of the preparer are old as soon as nobody holds it. */
export async function poolCounts(db: Db, options: { readonly maxTimeMS?: number } = {}) {
  const count = async (place: 'open' | 'prepared') => {
    const rows = await places(db).aggregate<{ _id: 'ready' | 'claimed' | 'invalid'; count: number }>([{ $match: { place } }, { $group: { _id: '$state', count: { $sum: 1 } } }], { ...options, hint: 'v1_pool_state' }).toArray()
    return { ready: 0, claimed: 0, invalid: 0, ...Object.fromEntries(rows.map(({ _id, count }) => [_id, count])) }
  }
  const open = await count('open'), prepared = await count('prepared'), [states, [record]] = await Promise.all([
    preparations(db).aggregate<{ _id: Preparation['state']; count: number }>([{ $group: { _id: '$state', count: { $sum: 1 } } }], { ...options, hint: 'v1_preparation_due' }).toArray(),
    preparerRecords(db).aggregate<PreparerRecord & { held: boolean }>([{ $match: { _id: 'preparer' } }, { $set: { held: { $and: [{ $ne: ['$owner', null] }, { $gt: ['$expiresAt', '$$NOW'] }] } } }], options).toArray()])
  return { open, prepared, preparations: { preparing: 0, waiting: 0, ready: 0, failed: 0, ...Object.fromEntries(states.map(({ _id, count }) => [_id, count])) } as Record<Preparation['state'], number>, preparer: record ?? null }
}
