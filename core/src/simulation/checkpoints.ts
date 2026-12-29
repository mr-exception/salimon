import { createHash } from 'node:crypto'
import { BSON, type ClientSession, type Db } from 'mongodb'
import type { WorldPublicationReference } from '../world/catalog'
import { worldEpochAfterTicks } from '../world/epoch'
import { checkpointSequence as decimal } from './critical-operations'
import { simulationId, type Epoch, type SimulationTick } from './scheduler'

const checkpointVersion = 1
const retainedGenerations = 12
// 60 fixed steps per second. Wall-clock staleness is independent of this cadence.
export const checkpointIntervalTicks = 300n
export const checkpointStaleAfterMs = 30_000

const chunkKinds = ['ships', 'characters', 'planetary-regions', 'scheduler'] as const
type ChunkKind = typeof chunkKinds[number]

export interface PhysicalChunk {
  readonly kind: ChunkKind
  readonly name: string
  /** Canonical bytes from the versioned domain codec, encoded as base64. */
  readonly payload: string
}

interface ChunkReference {
  readonly kind: ChunkKind
  readonly name: string
  readonly digest: string
}

interface StoredChunk extends PhysicalChunk {
  readonly _id: string
  readonly version: number
}

interface Manifest {
  readonly _id: string
  readonly version: number
  readonly regionId: string
  readonly generation: string
  readonly fence: number
  readonly tick: string
  readonly epoch: Epoch
  readonly publication: WorldPublicationReference
  readonly watermark: string
  readonly chunks: readonly ChunkReference[]
}

interface HeadEntry {
  readonly digest: string
  readonly generation: string
}

interface Head {
  readonly _id: string
  readonly entries: readonly HeadEntry[]
  readonly publishedAt: Date
}

interface Candidate {
  readonly manifest: Manifest
  readonly previous: string | null
}

type OwnerTransaction = <T>(fence: number, action: (session: ClientSession) => Promise<T>) => Promise<T>

const hexDigest = (value: string) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const hash = (fields: readonly unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const validFence = (fence: number) => Number.isSafeInteger(fence) && fence > 0
const chunkKey = (chunk: Pick<PhysicalChunk, 'kind' | 'name'>) => chunk.kind + ':' + chunk.name
const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0
const catalogFields = (value: WorldPublicationReference) => [value.revision, value.worldDigest, value.motionDigest]
const epochFields = (value: Epoch) => [value.scale, value.day, value.nanos]

function chunkDigest(chunk: PhysicalChunk) {
  if (!chunkKinds.includes(chunk.kind) || !simulationId(chunk.name) || typeof chunk.payload !== 'string' ||
      Buffer.from(chunk.payload, 'base64').toString('base64') !== chunk.payload) {
    throw Error('Invalid physical checkpoint chunk')
  }
  return hash([checkpointVersion, chunk.kind, chunk.name, chunk.payload])
}

function manifestDigest(record: Omit<Manifest, '_id'>) {
  return hash([record.version, record.regionId, record.generation, record.fence, record.tick,
    epochFields(record.epoch), catalogFields(record.publication), record.watermark,
    record.chunks.map(chunk => [chunk.kind, chunk.name, chunk.digest])])
}

function checkReferences(chunks: readonly ChunkReference[]) {
  if (!Array.isArray(chunks) || chunks.some(chunk => !chunk || !chunkKinds.includes(chunk.kind) ||
      !simulationId(chunk.name) || !hexDigest(chunk.digest)) ||
      chunks.some((chunk, index) => index > 0 && compare(chunkKey(chunks[index - 1]!), chunkKey(chunk)) >= 0) ||
      !chunkKinds.every(kind => chunks.some(chunk => chunk.kind === kind))) {
    throw Error('Invalid physical checkpoint chunk set')
  }
}

function checkHead(head: Head | null) {
  if (head && (!Array.isArray(head.entries) || head.entries.length === 0 || head.entries.length > retainedGenerations ||
      !(head.publishedAt instanceof Date) || !Number.isFinite(head.publishedAt.getTime()) ||
      head.entries.some((entry, index) => !entry || !hexDigest(entry.digest) || !decimal(entry.generation) ||
        (index > 0 && BigInt(head.entries[index - 1]!.generation) - BigInt(entry.generation) !== 1n)))) {
    throw Error('Invalid physical checkpoint head')
  }
}

/** Durable storage for physical snapshots. The region owner supplies the tick-consistent
 * domain bytes and watermark. Reconciliation and safe activation belong to its caller.
 */
export function physicalCheckpointStore(db: Db, publication: WorldPublicationReference, epochOrigin: Epoch,
  transact: OwnerTransaction, ioTimeoutMs: number) {
  const catalog = { ...publication }
  const origin = { ...epochOrigin }
  const manifests = db.collection<Manifest>('simulation_checkpoint_manifests')
  const chunks = db.collection<StoredChunk>('simulation_checkpoint_chunks')
  const heads = db.collection<Head>('simulation_checkpoint_heads')

  function validateManifest(record: Manifest | null, regionId: string, fence: number, entry: HeadEntry): Manifest {
    if (!record || record.version !== checkpointVersion || record.regionId !== regionId ||
        record.generation !== entry.generation || !validFence(record.fence) || record.fence > fence ||
        !decimal(record.tick) || !decimal(record.watermark) || !record.epoch || !record.publication ||
        JSON.stringify(epochFields(record.epoch)) !== JSON.stringify(epochFields(worldEpochAfterTicks(origin, record.tick))) ||
        JSON.stringify(catalogFields(record.publication)) !== JSON.stringify(catalogFields(catalog))) {
      throw Error('Invalid physical checkpoint manifest')
    }
    checkReferences(record.chunks)
    if (manifestDigest(record) !== entry.digest) throw Error('Physical checkpoint manifest checksum mismatch')
    return record
  }

  async function loadEntry(regionId: string, fence: number, entry: HeadEntry, session: ClientSession) {
    const record = await manifests.findOne({ _id: entry.digest }, { session })
    let manifest: Manifest
    try { manifest = validateManifest(record, regionId, fence, entry) } catch { return null }
    const records = await chunks.find({ _id: { $in: manifest.chunks.map(chunk => chunk.digest) } }, { session }).toArray()
    const byDigest = new Map(records.map(chunk => [chunk._id, chunk]))
    const state: PhysicalChunk[] = []
    for (const reference of manifest.chunks) {
      const row = byDigest.get(reference.digest)
      if (!row || row.version !== checkpointVersion || row.kind !== reference.kind || row.name !== reference.name) return null
      try { if (chunkDigest(row) !== reference.digest) return null } catch { return null }
      state.push({ kind: row.kind, name: row.name, payload: row.payload })
    }
    return { manifest, state }
  }

  async function stage(context: SimulationTick, watermark: string, state: readonly PhysicalChunk[],
    session: ClientSession): Promise<Candidate> {
    const { regionId, fence, tick, epoch } = context
    if (!simulationId(regionId) || !validFence(fence) || !decimal(tick) || !decimal(watermark) ||
        JSON.stringify(epochFields(epoch)) !== JSON.stringify(epochFields(worldEpochAfterTicks(origin, tick)))) {
      throw Error('Invalid physical checkpoint context')
    }
    const stored = state.map(chunk => ({
      _id: chunkDigest(chunk), version: checkpointVersion, kind: chunk.kind, name: chunk.name, payload: chunk.payload,
    })).sort((left, right) => compare(chunkKey(left), chunkKey(right)))
    const references = stored.map(chunk => ({ kind: chunk.kind, name: chunk.name, digest: chunk._id }))
    checkReferences(references)
    // Respect the server's BSON format ceiling without adopting a production chunk-size budget.
    if (stored.some(chunk => BSON.calculateObjectSize(chunk) >= 16 * 1024 * 1024)) {
      throw Error('Physical checkpoint chunk exceeds MongoDB document size')
    }
    const head = await heads.findOne({ _id: regionId }, { session })
    checkHead(head)
    const prior = head?.entries[0]
    const generation = (BigInt(prior?.generation ?? '0') + 1n).toString()
    if (!decimal(generation)) throw Error('Physical checkpoint generation exhausted')
    const record = { version: checkpointVersion, regionId, generation, fence, tick, epoch,
      publication: catalog, watermark, chunks: references }
    const manifest = { _id: manifestDigest(record), ...record }
    for (const chunk of stored) {
      await chunks.updateOne({ _id: chunk._id }, { $setOnInsert: chunk }, { upsert: true, session })
    }
    await manifests.updateOne({ _id: manifest._id }, { $setOnInsert: manifest }, { upsert: true, session })
    return { manifest, previous: prior?.digest ?? null }
  }

  async function publish(candidate: Candidate, session: ClientSession,
    beforePublication?: (session: ClientSession) => Promise<void>): Promise<Date> {
    const { manifest, previous } = candidate
    const id = { _id: manifest.regionId }
    const entry = { digest: manifest._id, generation: manifest.generation }
    const head = await heads.findOne(id, { session })
    checkHead(head)
    const prior = head?.entries[0]
    if ((prior?.digest ?? null) !== previous ||
        BigInt(entry.generation) !== BigInt(prior?.generation ?? '0') + 1n) {
      throw Error('Physical checkpoint head changed')
    }
    const loaded = await loadEntry(manifest.regionId, manifest.fence, entry, session)
    if (!loaded || loaded.manifest.fence !== manifest.fence) throw Error('Physical checkpoint candidate failed verification')
    if (prior) {
      const priorRecord = await loadEntry(manifest.regionId, manifest.fence, prior, session)
      if (priorRecord && (BigInt(priorRecord.manifest.tick) > BigInt(loaded.manifest.tick) ||
          BigInt(priorRecord.manifest.watermark) > BigInt(loaded.manifest.watermark))) {
        throw Error('Physical checkpoint would move authority backward')
      }
    }
    await beforePublication?.(session)
    const entries = [entry, ...(head?.entries ?? [])].slice(0, retainedGenerations)
    const result = await heads.findOneAndUpdate(id, { $set: { entries }, $currentDate: { publishedAt: true } },
      { upsert: true, returnDocument: 'after', session })
    if (!result) throw Error('Physical checkpoint head publication failed')
    const retired = head?.entries.slice(retainedGenerations - 1).map(record => record.digest) ?? []
    if (retired.length) await manifests.deleteMany({ _id: { $in: retired } }, { session })
    return result.publishedAt
  }

  return {
    async stage(requested: SimulationTick, watermark: string, state: readonly PhysicalChunk[]) {
      const context = structuredClone(requested)
      const snapshot = state.map(chunk => ({ ...chunk }))
      return transact(context.fence, session => stage(context, watermark, snapshot, session))
    },

    async publish(staged: Candidate, beforePublication?: (session: ClientSession) => Promise<void>) {
      const candidate = structuredClone(staged)
      return transact(candidate.manifest.fence, session => publish(candidate, session, beforePublication))
    },

    recover<T extends { readonly watermark: string }>(requested: SimulationTick,
      reconstruct: (session: ClientSession) => Promise<{ result: T; chunks: readonly PhysicalChunk[] }>,
      beforePublication: () => void) {
      const context = structuredClone(requested)
      return transact(context.fence, async session => {
        const { result, chunks } = await reconstruct(session)
        const candidate = await stage(context, result.watermark, chunks, session)
        await publish(candidate, session, async () => beforePublication())
        return result
      })
    },

    async hasHead(regionId: string, session: ClientSession) {
      return (await heads.findOne({ _id: regionId }, { session, projection: { _id: 1 } })) !== null
    },

    /** The operation that every checkpoint a recovery could start from already holds, or null while that is not proven. */
    async coveredWatermark(regionId: string, fence: number, session: ClientSession) {
      const head = await heads.findOne({ _id: regionId }, { session })
      checkHead(head)
      if (head?.entries.length !== retainedGenerations) return null
      const records = new Map((await manifests.find({ _id: { $in: head.entries.map(({ digest }) => digest) } }, { session }).toArray())
        .map(record => [record._id, record]))
      const watermarks = head.entries.map(entry => BigInt(validateManifest(records.get(entry.digest) ?? null, regionId, fence, entry).watermark))
      return watermarks.reduce((least, watermark) => watermark < least ? watermark : least).toString()
    },

    /** Remove contents that no manifest names, a limited number at a time in the order of their digests. The owner row of
     * the transaction keeps every writer of manifests out meanwhile. Returns where to go on, or null at the end. */
    async collect(regionId: string, after: string | null, limit: number, session: ClientSession) {
      const head = await heads.findOne({ _id: regionId }, { session })
      checkHead(head)
      if (head) {
        // Candidates that were never published. A newer one than the head can still be on its way.
        const newest = BigInt(head.entries[0]!.generation)
        const abandoned = (await manifests.find({ regionId, _id: { $nin: head.entries.map(({ digest }) => digest) } },
          { session, projection: { generation: 1 } }).limit(limit).toArray()).filter(({ generation }) => BigInt(generation) <= newest)
        if (abandoned.length) await manifests.deleteMany({ _id: { $in: abandoned.map(({ _id }) => _id) } }, { session })
      }
      const digests = (await chunks.find(after === null ? {} : { _id: { $gt: after } }, { session, projection: { _id: 1 } })
        .sort({ _id: 1 }).limit(limit).toArray()).map(({ _id }) => _id)
      const named = new Set((await manifests.aggregate<{ _id: string }>([{ $match: { 'chunks.digest': { $in: digests } } }, { $unwind: '$chunks' },
        { $group: { _id: '$chunks.digest' } }], { session }).toArray()).map(({ _id }) => _id))
      const unused = digests.filter(digest => !named.has(digest))
      if (unused.length) await chunks.deleteMany({ _id: { $in: unused } }, { session })
      return { removed: unused.length, next: digests.length === limit ? digests.at(-1)! : null }
    },

    async *retained(regionId: string, fence: number) {
      if (!simulationId(regionId) || !validFence(fence)) throw Error('Invalid physical checkpoint recovery context')
      const head = await heads.findOne({ _id: regionId }, { readConcern: { level: 'majority' }, maxTimeMS: ioTimeoutMs })
      checkHead(head)
      for (const entry of head?.entries ?? []) {
        const loaded = await transact(fence, session => loadEntry(regionId, fence, entry, session))
        if (loaded) yield loaded
      }
    },
  }
}
