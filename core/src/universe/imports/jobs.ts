import { randomUUID } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'
import { Binary, type Db } from 'mongodb'
import { createIndex } from '../../indexes'
import { shipTransaction } from '../../ship/ship-custody'
import { canonicalJson, isName, sha256 } from '../canonical'
import { aliasKey, recordDigest, type Alias, type CatalogRecord } from '../records'
import { activeRelease, openRelease, universePublisher, type ActiveRelease, type CatalogSource } from '../store'
import type { Adapter, Issue, Page } from './adapter'
import { MalformedSource } from './csv'
import { SourceError, fetchLimits, passing, requestSource, type Failure } from './fetch'

/** Bounds of one import. `leaseMs` is longer than the longest request, so a slow worker keeps its job. */
export const importLimits = { pages: 500, bytes: 256 * 1024 * 1024, attempts: 8, malformedAttempts: 3, leaseMs: 5 * 60_000, firstDelayMs: 5_000, longestDelayMs: 60 * 60_000 } as const
const majority = { writeConcern: shipTransaction.writeConcern }

interface StoredPage { readonly cursor: string; readonly artifact: string; readonly rows: number; readonly bytes: number; readonly retrievedAt: Date }
export interface ImportJob {
  /** The layer that it stages has the same name. */
  readonly _id: string
  readonly adapter: string
  readonly provider: string
  readonly parameters: object
  /** The release that was active when the import was asked for. The layer only holds what that one does not have. */
  readonly base: Pick<ActiveRelease, 'release' | 'digest'> | null
  readonly status: 'waiting' | 'staged' | 'failed' | 'cancelled'
  /** What to ask for next. Null once every page is there. */
  readonly cursor: string | null
  readonly expected: number | null
  readonly pages: readonly StoredPage[]
  readonly rows: number
  readonly bytes: number
  /** Tries of the current page that failed. */
  readonly attempts: number
  readonly nextAttemptAt: Date
  readonly lastFailure: Failure | null
  readonly lease: { readonly token: string; readonly until: Date } | null
  /** No layer if the source has nothing new. */
  readonly result: { readonly layer: string | null; readonly digest: string | null; readonly records: number; readonly kept: number; readonly proposals: number; readonly unplaced: number; readonly quarantined: number } | null
  readonly createdAt: Date
  readonly updatedAt: Date
}
interface StoredArtifact { readonly _id: string; readonly bytes: number; readonly gzip: Binary; readonly storedAt: Date }
/** An artifact as text, checked against its name. */
export async function readArtifact(db: Db, digest: string): Promise<string> {
  const stored = await db.collection<StoredArtifact>('universe_artifacts').findOne({ _id: digest }), bytes = stored && gunzipSync(stored.gzip.buffer, { maxOutputLength: 64 * 1024 * 1024 })
  if (!bytes || sha256(bytes) !== digest) throw Error('Artifact is missing or changed: ' + digest)
  return bytes.toString('utf8')
}
interface StoredProvider { readonly _id: string; readonly nextRequestAt: Date }

/** Additive and idempotent. */
export async function applyImportIndexes(db: Db, signal?: AbortSignal) {
  for (const name of ['universe_artifacts', 'universe_import_providers']) {
    signal?.throwIfAborted()
    await db.createCollection(name)
  }
  await createIndex(db.collection('universe_import_jobs'), { status: 1, nextAttemptAt: 1 }, { name: 'v1_import_due' }, signal)
  await createIndex(db.collection('universe_quarantine'), { job: 1, outcome: 1, reason: 1 }, { name: 'v1_quarantine_reason' }, signal)
}

/** What of an import is new. A body that is already published stays as it is, and a difference is only reported. */
function additions(records: readonly CatalogRecord[], issues: readonly Issue[], byId: ReadonlyMap<string, CatalogRecord>, byAlias: ReadonlyMap<string, CatalogRecord>) {
  const added: CatalogRecord[] = [], more: Issue[] = []
  for (const record of records) {
    const before = byId.get(record.id), other = record.aliases.map(alias => byAlias.get(aliasKey(alias))).find(found => found && found.id !== record.id)
    if (other) more.push({ id: record.id, outcome: 'quarantined', reason: 'alias_of_another_body' })
    else if (!before) added.push(record)
    else if (recordDigest(before) !== recordDigest(record)) more.push({ id: record.id, outcome: 'proposal', reason: 'changed:' + differences(before, record).join(',') })
  }
  return { records: added, issues: [...issues, ...more] }
}
function differences(before: CatalogRecord, after: CatalogRecord) {
  const fields = (Object.keys(after) as (keyof CatalogRecord)[]).filter(key => key !== 'quantities' && canonicalJson(before[key]) !== canonicalJson(after[key]))
  const names = new Set([...Object.keys(before.quantities), ...Object.keys(after.quantities)] as (keyof CatalogRecord['quantities'])[])
  return [...fields, ...[...names].filter(name => canonicalJson(before.quantities[name] ?? null) !== canonicalJson(after.quantities[name] ?? null))].sort()
}

export interface ImportOptions {
  readonly send?: typeof fetch
  readonly now?: () => Date
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<unknown>
  readonly random?: () => number
  readonly timeoutMs?: number
  readonly maximumPageBytes?: number
}

/** Imports that survive a restart. Only an operator command uses this, so no player and no tick ever waits for a source.
 * The result is a complete layer that no release names yet. */
export function universeImports(db: Db, adapters: readonly Adapter<never>[], { send, now = () => new Date(), wait = (ms, signal) => delay(ms, undefined, { signal }), random = Math.random,
  timeoutMs = fetchLimits.timeoutMs, maximumPageBytes = fetchLimits.maximumBytes }: ImportOptions = {}) {
  const jobs = db.collection<ImportJob>('universe_import_jobs'), artifacts = db.collection<StoredArtifact>('universe_artifacts'), providers = db.collection<StoredProvider>('universe_import_providers')
  const quarantine = db.collection<{ _id: string; job: string } & Issue>('universe_quarantine'), known = new Map(adapters.map(adapter => [adapter.id, adapter as unknown as Adapter]))
  const later = (ms: number) => new Date(now().getTime() + ms)

  /** Change a job that this worker still holds. */
  async function change(job: ImportJob, set: Partial<ImportJob>, more: object = {}): Promise<ImportJob> {
    const changed = await jobs.findOneAndUpdate({ _id: job._id, status: 'waiting', 'lease.token': job.lease!.token }, { $set: { ...set, updatedAt: now() }, ...more }, { returnDocument: 'after', ...majority })
    if (!changed) throw Error('Another worker has this import: ' + job._id)
    return changed
  }

  /** Wait for the turn of this worker. The time of the next request is kept in the database, so that several workers together stay within the rate of a provider. */
  async function takeTurn({ provider, minimumIntervalMs }: Adapter, signal: AbortSignal) {
    await providers.updateOne({ _id: provider }, { $setOnInsert: { nextRequestAt: new Date(0) } }, { upsert: true, ...majority })
    const at = now(), before = await providers.findOneAndUpdate({ _id: provider }, [{ $set: { nextRequestAt: { $add: [{ $max: ['$nextRequestAt', at] }, minimumIntervalMs] } } }], majority)
    const pause = before!.nextRequestAt.getTime() - at.getTime()
    if (pause > importLimits.leaseMs / 2) throw new SourceError('rate_limited', pause)
    if (pause > 0) await wait(pause, signal)
    signal.throwIfAborted()
  }

  async function storeArtifact(bytes: Buffer) {
    await artifacts.updateOne({ _id: sha256(bytes) }, { $setOnInsert: { bytes: bytes.byteLength, gzip: new Binary(gzipSync(bytes)), storedAt: now() } }, { upsert: true, ...majority })
  }

  const loadPage = async ({ cursor, artifact }: StoredPage): Promise<Page> => ({ cursor, text: await readArtifact(db, artifact) })

  async function nextPage(job: ImportJob, adapter: Adapter, signal: AbortSignal) {
    const cursor = job.cursor!
    if (job.pages.length >= importLimits.pages || job.bytes >= importLimits.bytes) throw new SourceError('too_large')
    await takeTurn(adapter, signal)
    const bytes = await requestSource(adapter.request(job.parameters, cursor), adapter.hosts, signal, { timeoutMs, maximumBytes: maximumPageBytes }, send)
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new SourceError('malformed') }
    const { rows, next, expected } = adapter.read(text, cursor, job.parameters), artifact = sha256(bytes), retrievedAt = now()
    if (next !== null && (next === cursor || job.pages.some(page => page.cursor === next))) throw new SourceError('malformed')
    // The bytes come first. A crash between the two leaves an artifact that the next try finds again.
    await storeArtifact(bytes)
    return change(job, { cursor: next, attempts: 0, lastFailure: null, lease: { ...job.lease!, until: later(importLimits.leaseMs) }, ...(expected !== undefined && { expected }) },
      { $push: { pages: { cursor, artifact, rows, bytes: bytes.byteLength, retrievedAt } }, $inc: { rows, bytes: bytes.byteLength } })
  }

  async function finish(job: ImportJob, adapter: Adapter) {
    if (job.expected !== null && job.expected !== job.rows) throw new SourceError('incomplete')
    const pages: Page[] = []
    for (const page of job.pages) pages.push(await loadPage(page))
    const base = job.base && await openRelease(db, job.base), published = async (aliases: readonly Alias[]) => await base?.byAliases(aliases) ?? new Map<string, CatalogRecord>()
    const { records: all, issues: found, references = [], documents = [], ephemerides: motions = [] } = await adapter.assemble(pages, job.parameters, published)
    if (!all.length && !found.length) throw new SourceError('incomplete')
    const { records, issues } = additions(all, found, await base?.byIds(all.map(({ id }) => id)) ?? new Map<string, CatalogRecord>(), await published(all.flatMap(({ aliases }) => aliases)))
    const ephemerides = motions.filter(({ body, digest }) => !base?.ephemerides(body).some(reference => reference.digest === digest))
    const source: CatalogSource = { ...adapter.source, query: canonicalJson({ adapter: adapter.id, parameters: job.parameters, request: adapter.request(job.parameters, job.pages.at(-1)!.cursor) }),
      artifacts: [...new Set(job.pages.map(({ artifact }) => artifact))], retrievedAt: job.pages.at(-1)!.retrievedAt.toISOString() }
    const held = await change(job, { lease: { ...job.lease!, until: later(importLimits.leaseMs) } })
    for (let start = 0; start < issues.length; start += 1000) {
      await quarantine.bulkWrite(issues.slice(start, start + 1000).map(issue => ({ replaceOne: { filter: { _id: `${job._id}|${issue.id}` }, replacement: { job: job._id, ...issue }, upsert: true } })), { ordered: false, ...majority })
    }
    for (const text of documents) await storeArtifact(Buffer.from(text))
    // A paper names its values, and the first source names the request that brought them.
    const sources = [source, ...references.map(reference => ({ ...source, ...reference, query: null, artifacts: [] }))]
    const layer = records.length || ephemerides.length ? await universePublisher(db, now).stageLayer({ id: job._id, kind: 'observed', sources, models: adapter.models, records, ephemerides }) : null
    const count = (outcome: Issue['outcome']) => issues.filter(issue => issue.outcome === outcome).length
    return change(held, { status: 'staged', lease: null, result: { layer: layer?.id ?? null, digest: layer?.digest ?? null, records: records.length, kept: all.length - records.length, proposals: count('proposal'), unplaced: count('unplaced'), quarantined: count('quarantined') } })
  }

  /** Put a job aside until its next try, or for good if another try cannot help. */
  async function failed(job: ImportJob, error: unknown) {
    const { category, retryAfterMs } = error instanceof SourceError ? error : error instanceof MalformedSource ? new SourceError('malformed') : new SourceError('internal')
    const attempts = job.attempts + 1, again = passing.has(category) ? attempts < importLimits.attempts : category === 'malformed' && attempts < importLimits.malformedAttempts
    const growing = Math.min(importLimits.firstDelayMs * 2 ** (attempts - 1), importLimits.longestDelayMs), pause = Math.max(retryAfterMs ?? 0, growing * (0.75 + random() / 2))
    if (category === 'rate_limited') await providers.updateOne({ _id: job.provider }, { $max: { nextRequestAt: later(pause) } }, majority)
    return change(job, { attempts, lastFailure: category, lease: null, status: again ? 'waiting' : 'failed', nextAttemptAt: later(again ? pause : 0) })
  }

  const api = {
    /** Ask for an import. The same request with the same name is the same job. */
    async request(name: string, adapterId: string, parameters: object): Promise<ImportJob> {
      const adapter = known.get(adapterId)
      if (!adapter || !isName(name)) throw Error('Unknown import source or invalid name')
      const checked = adapter.check(parameters), at = now(), active = await activeRelease(db)
      await jobs.updateOne({ _id: name }, { $setOnInsert: { adapter: adapter.id, provider: adapter.provider, parameters: checked, base: active && { release: active.release, digest: active.digest }, status: 'waiting', cursor: adapter.first, expected: null, pages: [], rows: 0, bytes: 0,
        attempts: 0, nextAttemptAt: at, lastFailure: null, lease: null, result: null, createdAt: at, updatedAt: at } }, { upsert: true, ...majority })
      const job = await jobs.findOne({ _id: name })
      if (job?.adapter !== adapter.id || canonicalJson(job.parameters) !== canonicalJson(checked)) throw Error('Another import has this name: ' + name)
      return job
    },
    status: (name: string) => jobs.findOne({ _id: name }),
    /** Let a failed import go on at the page where it stopped. */
    retry: (name: string) => jobs.findOneAndUpdate({ _id: name, status: 'failed' }, { $set: { status: 'waiting', attempts: 0, nextAttemptAt: now(), updatedAt: now() } }, { returnDocument: 'after', ...majority }),
    cancel: (name: string) => jobs.findOneAndUpdate({ _id: name, status: { $in: ['waiting', 'failed'] } }, { $set: { status: 'cancelled', lease: null, updatedAt: now() } }, { returnDocument: 'after', ...majority }),

    /** Work on one import that is due, until it is complete or has to pause. Null if none is due. */
    async work(signal: AbortSignal): Promise<ImportJob | null> {
      const at = now()
      let job = await jobs.findOneAndUpdate({ status: 'waiting', adapter: { $in: [...known.keys()] }, nextAttemptAt: { $lte: at }, $or: [{ lease: null }, { 'lease.until': { $lte: at } }] },
        { $set: { lease: { token: randomUUID(), until: later(importLimits.leaseMs) }, updatedAt: at } }, { sort: { nextAttemptAt: 1 }, returnDocument: 'after', ...majority })
      if (!job) return null
      const adapter = known.get(job.adapter)!
      try {
        while (job.cursor !== null) job = await nextPage(job, adapter, signal)
        return await finish(job, adapter)
      } catch (error) {
        // A stop is no failure of the source. The next worker goes on at the same page.
        if (signal.aborted) {
          await jobs.updateOne({ _id: job._id, 'lease.token': job.lease!.token }, { $set: { lease: null } }, majority)
          throw error
        }
        const after = await failed(job, error)
        if (after.lastFailure === 'internal') throw error
        return after
      }
    },

    /** Work on one import to its end, waiting as long as its source asks for. */
    async finish(name: string, signal: AbortSignal): Promise<ImportJob> {
      for (;;) {
        const job = await jobs.findOne({ _id: name })
        if (!job) throw Error('Unknown import: ' + name)
        if (job.status !== 'waiting') return job
        const due = Math.max(job.nextAttemptAt.getTime(), job.lease?.until.getTime() ?? 0) - now().getTime()
        if (due > 0 || !await api.work(signal)) await wait(Math.min(Math.max(due, 1000), 60_000), signal)
      }
    },
  }
  return api
}
