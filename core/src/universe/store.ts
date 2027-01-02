import { MongoBulkWriteError, type ClientSession, type CreateIndexesOptions, type Db, type IndexSpecification } from 'mongodb'
import { createIndex } from '../indexes'
import { shipTransaction } from '../ship/ship-custody'
import { canonicalDigest, isDigest, isName } from './canonical'
import { sectorKey, sectorOf } from './coordinates'
import { aliasKey, checkRecord, isBodyId, recordDigest, type Alias, type CatalogRecord } from './records'

/** Where the values of a layer come from. An observation names the exact request and the bytes of its answer. */
export interface CatalogSource {
  readonly id: string
  readonly release: string
  readonly query: string | null
  readonly artifacts: readonly string[]
  readonly retrievedAt: string | null
  readonly attribution: string
  /** `unreviewed` allows private development only. Public use waits for the owner. */
  readonly use: 'authored' | 'unreviewed'
}
export interface LayerInput {
  readonly id: string
  readonly kind: 'observed' | 'published'
  readonly sources: readonly CatalogSource[]
  readonly models: readonly string[]
  readonly records: readonly CatalogRecord[]
  /** Measured motion of bodies for stretches of time. It is no part of the bodies, so that a later stretch changes none of them. */
  readonly ephemerides?: readonly EphemerisReference[]
}
/** The artifact that holds the samples of one body from one Julian day to another. */
export interface EphemerisReference { readonly body: string; readonly fromJd: number; readonly toJd: number; readonly digest: string }
interface PartitionReference { readonly sector: string; readonly part: number; readonly records: number; readonly digest: string }
export interface LayerManifest extends Omit<LayerInput, 'records'> {
  readonly schema: 1
  readonly partitions: readonly PartitionReference[]
  readonly records: number
}
interface StoredLayer { readonly _id: string; readonly digest: string; readonly manifest: LayerManifest; readonly status: 'staging' | 'complete' | 'discarded'; readonly stagedAt: Date; readonly completedAt?: Date }
interface StoredPartition { readonly _id: string; readonly layer: string; readonly sector: string; readonly part: number; readonly entries: readonly (readonly [id: string, digest: string])[]; readonly digest: string }
interface StoredRecord {
  readonly _id: string; readonly layer: string; readonly id: string; readonly systemId: string; readonly parentId: string | null; readonly kind: string; readonly basis: string
  readonly sector: string; readonly part: number; readonly aliases: readonly string[]; readonly digest: string; readonly record: CatalogRecord
}

/** One complete universe: fixed layers and, for everything that they do not have, one fixed recipe. */
export interface ReleaseManifest {
  readonly schema: 1
  readonly id: string
  readonly layers: readonly { readonly id: string; readonly digest: string }[]
  readonly recipe: { readonly id: string; readonly digest: string; readonly definition: Readonly<Record<string, unknown>> } | null
}
interface StoredRelease { readonly _id: string; readonly digest: string; readonly manifest: ReleaseManifest; readonly publishedAt: Date }
export interface ActiveRelease { readonly release: string; readonly digest: string; readonly sequence: number }
interface StoredHead extends ActiveRelease { readonly _id: 'active'; readonly activatedAt: Date }
interface StoredActivation extends ActiveRelease { readonly _id: number; readonly previous: string | null; readonly activatedAt: Date }

/** Bounds of one layer, of one part of a sector and of one read. */
export const catalogLimits = { recordsPerPart: 1000, partitionsPerLayer: 20_000, recordsPerLayer: 250_000, layersPerRelease: 16, page: 1000 } as const
const majority = { writeConcern: shipTransaction.writeConcern }

const indexes: readonly [collection: string, key: IndexSpecification, options: CreateIndexesOptions][] = [
  ['universe_records', { id: 1, layer: 1 }, { name: 'v1_record_id', unique: true }],
  ['universe_records', { layer: 1, sector: 1, part: 1, id: 1 }, { name: 'v1_record_sector' }],
  ['universe_records', { systemId: 1, layer: 1, id: 1 }, { name: 'v1_record_system' }],
  ['universe_records', { parentId: 1, layer: 1, id: 1 }, { name: 'v1_record_parent' }],
  ['universe_records', { aliases: 1, layer: 1 }, { name: 'v1_record_alias' }],
  ['universe_records', { layer: 1, kind: 1, id: 1 }, { name: 'v1_record_kind' }],
]
/** Additive and idempotent. */
export async function applyUniverseIndexes(db: Db, signal?: AbortSignal) {
  for (const name of ['universe_partitions', 'universe_layers', 'universe_releases', 'universe_heads', 'universe_activations']) {
    signal?.throwIfAborted()
    await db.createCollection(name)
  }
  for (const [collection, key, options] of indexes) await createIndex(db.collection(collection), key, options, signal)
}

const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const partitionId = (layer: string, sector: string, part: number) => `${layer}|${sector}|${part}`
const partitionDigest = (layer: string, sector: string, part: number, entries: StoredPartition['entries']) => canonicalDigest('partition', [layer, sector, part, entries])

/** Check a layer as a whole and cut it into bounded parts. The result does not depend on the order of the records. */
export function layerContent({ id: layer, kind, sources, models, records, ephemerides = [] }: LayerInput) {
  if (!isName(layer) || kind !== 'observed' && kind !== 'published' || !models.every(isName)) throw Error('Invalid catalog layer')
  if (!records.length && !ephemerides.length || records.length > catalogLimits.recordsPerLayer) throw Error('Catalog layer is empty or too large')
  for (const source of sources) {
    if (!isName(source.id) || !isName(source.release) || !source.attribution || !source.artifacts.every(isDigest) || source.use !== 'authored' && source.use !== 'unreviewed') throw Error('Invalid catalog source')
  }
  if (ephemerides.length > 1000 || !ephemerides.every(({ body, fromJd, toJd, digest }) => isBodyId(body) && Number.isFinite(fromJd) && fromJd < toJd && Number.isFinite(toJd) && isDigest(digest))) throw Error('Invalid ephemeris of a catalog layer')
  const known = new Set([...sources.map(({ id }) => id), ...models]), ids = new Map<string, CatalogRecord>(), aliases = new Set<string>()
  for (const record of records) {
    checkRecord(record)
    if (ids.has(record.id)) throw Error('Repeated catalog record ' + record.id)
    ids.set(record.id, record)
    for (const key of record.aliases.map(aliasKey)) {
      if (aliases.has(key)) throw Error('Two records of one layer share the alias ' + key)
      aliases.add(key)
    }
    const origins = [record.state, record.orbit, ...Object.values(record.quantities)]
    if (origins.some(value => value?.basis === 'observed' && !known.has(value.from))) throw Error('Observation without a source in ' + record.id)
  }
  const sectors = new Map<string, CatalogRecord[]>()
  for (const record of ids.values()) {
    const system = ids.get(record.systemId)
    // Bodies lie in the sector of their system. A layer can add bodies to a system of another layer, which have no sector here.
    const sector = system?.state ? sectorKey(sectorOf(system.state.position)) : 'elsewhere'
    const list = sectors.get(sector)
    if (list) list.push(record)
    else sectors.set(sector, [record])
  }
  const partitions: StoredPartition[] = [], stored: StoredRecord[] = []
  for (const [sector, list] of [...sectors].sort(([a], [b]) => order(a, b))) {
    list.sort((a, b) => order(a.id, b.id))
    for (let part = 0; part * catalogLimits.recordsPerPart < list.length; part++) {
      const entries = list.slice(part * catalogLimits.recordsPerPart, (part + 1) * catalogLimits.recordsPerPart).map(record => {
        const digest = recordDigest(record), { id, systemId, parentId, kind, basis } = record
        stored.push({ _id: `${layer}|${id}`, layer, id, systemId, parentId, kind, basis, sector, part, aliases: record.aliases.map(aliasKey), digest, record })
        return [id, digest] as const
      })
      partitions.push({ _id: partitionId(layer, sector, part), layer, sector, part, entries, digest: partitionDigest(layer, sector, part, entries) })
    }
  }
  if (partitions.length > catalogLimits.partitionsPerLayer) throw Error('Catalog layer has too many partitions')
  const manifest: LayerManifest = { schema: 1, id: layer, kind, sources, models, records: stored.length, ...(ephemerides.length > 0 && { ephemerides }),
    partitions: partitions.map(({ sector, part, entries, digest }) => ({ sector, part, records: entries.length, digest })) }
  return { manifest, digest: canonicalDigest('layer', manifest), partitions, stored }
}

export const releaseDigest = (manifest: ReleaseManifest) => canonicalDigest('release', manifest)
export function checkRelease(manifest: ReleaseManifest) {
  const { schema, id, layers, recipe } = manifest
  if (schema !== 1 || !isName(id) || !layers.length || layers.length > catalogLimits.layersPerRelease || !layers.every(layer => isName(layer.id) && isDigest(layer.digest)) ||
      new Set(layers.map(layer => layer.id)).size !== layers.length || recipe !== null && !(isName(recipe.id) && canonicalDigest('recipe', recipe.definition) === recipe.digest)) throw Error('Invalid catalog release')
  return manifest
}

/** Write access for whoever prepares a universe. Nothing that it writes is visible before a release with it is active. */
export function universePublisher(db: Db, now = () => new Date()) {
  const layers = db.collection<StoredLayer>('universe_layers'), partitions = db.collection<StoredPartition>('universe_partitions'), records = db.collection<StoredRecord>('universe_records')
  const releases = db.collection<StoredRelease>('universe_releases'), heads = db.collection<StoredHead>('universe_heads'), activations = db.collection<StoredActivation>('universe_activations')

  /** Insert what is missing. What an earlier try left behind has to be the same. */
  async function insertMissing<Document extends { _id: string; digest: string }>(collection: { insertMany(documents: Document[], options: object): Promise<unknown>; find(filter: object, options: object): { toArray(): Promise<Document[]> } }, documents: Document[]) {
    for (let start = 0; start < documents.length; start += catalogLimits.page) {
      const page = documents.slice(start, start + catalogLimits.page)
      try { await collection.insertMany(page, { ordered: false, ...majority }) } catch (error) {
        if (!(error instanceof MongoBulkWriteError) || error.code !== 11000) throw error
        const existing = new Map((await collection.find({ _id: { $in: page.map(({ _id }) => _id) } }, { projection: { digest: 1 } }).toArray()).map(({ _id, digest }) => [_id, digest]))
        const other = page.find(({ _id, digest }) => existing.get(_id) !== digest)
        if (other) throw Error('Catalog already holds something else as ' + other._id)
      }
    }
  }

  /** A solid body that players can already know never changes and never goes away. The recipe decides over bodies that are in no layer, so it stays too. Newer science about it is a proposal. */
  async function keepPublished(next: ReleaseManifest, ids: readonly string[]) {
    const active = await heads.findOne({ _id: 'active' }), before = active && await releases.findOne({ _id: active.release })
    const recipe = before?.manifest.recipe
    if (recipe && next.recipe?.digest !== recipe.digest) throw Error('A release must keep the published recipe')
    const replaced = before?.manifest.layers.map(({ id }) => id).filter(id => !ids.includes(id)) ?? []
    if (!replaced.length) return
    const [changed] = await records.aggregate([{ $match: { layer: { $in: replaced }, kind: { $in: ['planet', 'moon', 'minor', 'station'] } } }, { $project: { id: 1, digest: 1 } },
      { $lookup: { from: 'universe_records', localField: 'id', foreignField: 'id', as: 'next', pipeline: [{ $match: { layer: { $in: ids } } }, { $project: { digest: 1 } }] } },
      { $match: { $expr: { $not: { $in: ['$digest', '$next.digest'] } } } }, { $limit: 1 }], { allowDiskUse: true }).toArray()
    if (changed) throw Error('A release must keep the published body ' + String(changed.id))
  }

  return {
    /** Write a layer that nobody reads yet. After a crash the same call goes on where it ended. */
    async stageLayer(input: LayerInput): Promise<{ readonly id: string; readonly digest: string }> {
      const { manifest, digest, partitions: parts, stored } = layerContent(input), { id } = manifest
      await layers.updateOne({ _id: id }, { $setOnInsert: { digest, manifest, status: 'staging', stagedAt: now() } }, { upsert: true, ...majority })
      const layer = await layers.findOne({ _id: id })
      if (layer?.digest !== digest) throw Error('Catalog layer already exists with other content: ' + id)
      if (layer.status === 'complete') return { id, digest }
      if (layer.status !== 'staging') throw Error('Catalog layer was discarded: ' + id)
      await insertMissing(records as never, [...stored])
      await insertMissing(partitions as never, [...parts])
      if (await records.countDocuments({ layer: id }) !== manifest.records) throw Error('Catalog layer holds records that it does not name: ' + id)
      await layers.updateOne({ _id: id, digest, status: 'staging' }, { $set: { status: 'complete', completedAt: now() } }, majority)
      return { id, digest }
    },

    /** Put complete layers together. A release never changes, and publishing one does not activate it. */
    async publish(manifest: ReleaseManifest): Promise<string> {
      checkRelease(manifest)
      const digest = releaseDigest(manifest), ids = manifest.layers.map(({ id }) => id)
      const before = await releases.findOne({ _id: manifest.id })
      if (before) {
        if (before.digest !== digest) throw Error('Catalog release already exists with other content: ' + manifest.id)
        return digest
      }
      const complete = new Map((await layers.find({ _id: { $in: ids }, status: 'complete' }, { projection: { digest: 1 } }).toArray()).map(({ _id, digest }) => [_id, digest]))
      if (manifest.layers.some(layer => complete.get(layer.id) !== layer.digest)) throw Error('Catalog release names a layer that is not complete')
      // One body has one definition, one source name belongs to one body, and every parent exists.
      const [repeated] = await records.aggregate([{ $match: { layer: { $in: ids } } }, { $group: { _id: '$id', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }, { $limit: 1 }], { allowDiskUse: true }).toArray()
      if (repeated) throw Error('Two layers of a release define ' + String(repeated._id))
      const [shared] = await records.aggregate([{ $match: { layer: { $in: ids }, 'aliases.0': { $exists: true } } }, { $unwind: '$aliases' },
        { $group: { _id: '$aliases', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }, { $limit: 1 }], { allowDiskUse: true }).toArray()
      if (shared) throw Error('Two bodies of a release share the alias ' + String(shared._id))
      const [orphan] = await records.aggregate([{ $match: { layer: { $in: ids }, parentId: { $ne: null } } }, { $group: { _id: { parentId: '$parentId', systemId: '$systemId' } } },
        { $lookup: { from: 'universe_records', localField: '_id.parentId', foreignField: 'id', as: 'parents', pipeline: [{ $match: { layer: { $in: ids } } }, { $project: { systemId: 1 } }] } },
        { $match: { $expr: { $not: { $in: ['$_id.systemId', '$parents.systemId'] } } } }, { $limit: 1 }], { allowDiskUse: true }).toArray()
      if (orphan) throw Error('A release has no parent ' + String(orphan._id.parentId))
      await keepPublished(manifest, ids)
      await releases.updateOne({ _id: manifest.id }, { $setOnInsert: { digest, manifest, publishedAt: now() } }, { upsert: true, ...majority })
      if ((await releases.findOne({ _id: manifest.id }))?.digest !== digest) throw Error('Catalog release already exists with other content: ' + manifest.id)
      return digest
    },

    /** Replace the active release, but only the one that the caller saw. Going back is the same step with an earlier release. */
    async activate(release: string, expected: string | null): Promise<ActiveRelease> {
      const stored = await releases.findOne({ _id: release })
      if (!stored || releaseDigest(checkRelease(stored.manifest)) !== stored.digest) throw Error('Unknown or changed catalog release: ' + release)
      return db.client.withSession(session => session.withTransaction(async () => {
        const head = await heads.findOne({ _id: 'active' }, { session })
        if (head?.release === release) return { release, digest: head.digest, sequence: head.sequence }
        if ((head?.release ?? null) !== expected) throw Error('Another catalog release is active')
        const next: ActiveRelease = { release, digest: stored.digest, sequence: (head?.sequence ?? 0) + 1 }, activatedAt = now()
        if (head) await heads.updateOne({ _id: 'active', sequence: head.sequence }, { $set: { ...next, activatedAt } }, { session })
        else await heads.insertOne({ _id: 'active', ...next, activatedAt }, { session })
        await activations.insertOne({ _id: next.sequence, ...next, previous: expected, activatedAt }, { session })
        return next
      }, shipTransaction))
    },

    /** Remove a layer that no release names, such as a refused import. */
    async discardLayer(id: string) {
      if (await releases.findOne({ 'manifest.layers.id': id }, { projection: { _id: 1 } })) throw Error('A release needs this catalog layer')
      const { matchedCount } = await layers.updateOne({ _id: id }, { $set: { status: 'discarded' } }, majority)
      if (!matchedCount) return
      await records.deleteMany({ layer: id }, majority)
      await partitions.deleteMany({ layer: id }, majority)
      await layers.deleteOne({ _id: id, status: 'discarded' }, majority)
    },
  }
}
export type UniversePublisher = ReturnType<typeof universePublisher>

export const activeRelease = async (db: Db, session?: ClientSession): Promise<ActiveRelease | null> => {
  const head = await db.collection<StoredHead>('universe_heads').findOne({ _id: 'active' }, { session })
  return head && { release: head.release, digest: head.digest, sequence: head.sequence }
}

/** Read one release. Every answer is checked against the digests of its release, and anything that does not fit throws. */
export async function openRelease(db: Db, { release, digest }: Pick<ActiveRelease, 'release' | 'digest'>) {
  const stored = await db.collection<StoredRelease>('universe_releases').findOne({ _id: release })
  if (!stored || stored.digest !== digest || releaseDigest(checkRelease(stored.manifest)) !== digest) throw Error('Catalog release is missing or changed: ' + release)
  const ids = stored.manifest.layers.map(({ id }) => id)
  const found = new Map((await db.collection<StoredLayer>('universe_layers').find({ _id: { $in: ids } }).toArray()).map(layer => [layer._id, layer]))
  const manifests = stored.manifest.layers.map(({ id, digest }) => {
    const layer = found.get(id)
    if (layer?.status !== 'complete' || layer.digest !== digest || canonicalDigest('layer', layer.manifest) !== digest) throw Error('Catalog layer is missing or changed: ' + id)
    return layer.manifest
  })
  const references = new Map(manifests.flatMap(({ id, partitions }) => partitions.map(reference => [partitionId(id, reference.sector, reference.part), reference])))
  const partitions = db.collection<StoredPartition>('universe_partitions'), records = db.collection<StoredRecord>('universe_records')
  const inRelease = { layer: { $in: ids } }

  function verifiedPartition(key: string, partition: StoredPartition | undefined) {
    const reference = references.get(key)
    if (!partition || !reference || partition.digest !== reference.digest || partitionDigest(partition.layer, partition.sector, partition.part, partition.entries) !== reference.digest) {
      throw Error('Catalog partition is missing or changed: ' + key)
    }
    return partition
  }
  /** Records as their partitions name them. */
  async function verified(stored: readonly StoredRecord[]) {
    const keys = [...new Set(stored.map(({ layer, sector, part }) => partitionId(layer, sector, part)))]
    const named = new Map((await partitions.find({ _id: { $in: keys } }).toArray()).map(partition => [partition._id, partition]))
    const digests = new Map(keys.flatMap(key => verifiedPartition(key, named.get(key)).entries.map(([id, digest]) => [key + '|' + id, digest] as const)))
    return stored.map(({ id, layer, sector, part, record }) => {
      if (record.id !== id || recordDigest(record) !== digests.get(partitionId(layer, sector, part) + '|' + id)) throw Error('Catalog record is changed: ' + id)
      return record
    })
  }
  const byId = (a: CatalogRecord, b: CatalogRecord) => order(a.id, b.id)

  return {
    reference: { release, digest }, recipe: stored.manifest.recipe, references: stored.manifest.layers, layers: manifests as readonly LayerManifest[],
    async byId(id: string): Promise<CatalogRecord | null> {
      const [found] = await verified(await records.find({ id, ...inRelease }).limit(1).toArray())
      return found ?? null
    },
    async byAlias(alias: Alias): Promise<CatalogRecord | null> {
      const [found] = await verified(await records.find({ aliases: aliasKey(alias), ...inRelease }).limit(1).toArray())
      return found ?? null
    },
    /** Many bodies at once, by the keys of their aliases. */
    async byAliases(aliases: readonly Alias[]): Promise<Map<string, CatalogRecord>> {
      const keys = [...new Set(aliases.map(aliasKey))], result = new Map<string, CatalogRecord>()
      for (let start = 0; start < keys.length; start += catalogLimits.page) {
        const page = keys.slice(start, start + catalogLimits.page)
        for (const record of await verified(await records.find({ aliases: { $in: page }, ...inRelease }).toArray())) for (const alias of record.aliases) result.set(aliasKey(alias), record)
      }
      return result
    },
    /** Many bodies at once, by their names. */
    async byIds(ids: readonly string[]): Promise<Map<string, CatalogRecord>> {
      const result = new Map<string, CatalogRecord>()
      for (let start = 0; start < ids.length; start += catalogLimits.page) {
        for (const record of await verified(await records.find({ id: { $in: ids.slice(start, start + catalogLimits.page) }, ...inRelease }).toArray())) result.set(record.id, record)
      }
      return result
    },
    /** A system with all its bodies. */
    async system(systemId: string): Promise<CatalogRecord[]> {
      const found = await records.find({ systemId, ...inRelease }).limit(catalogLimits.page + 1).toArray()
      if (found.length > catalogLimits.page) throw Error('Catalog system is too large: ' + systemId)
      return (await verified(found)).sort(byId)
    },
    /** One page of what goes around a body. */
    async children(parentId: string, { after = '', limit = 100 } = {}): Promise<CatalogRecord[]> {
      return verified(await records.find({ parentId, ...inRelease, id: { $gt: after } }).sort({ id: 1 }).limit(Math.min(limit, catalogLimits.page)).toArray())
    },
    /** Everything in one sector, complete or not at all, and if wanted only of some layers. */
    async sector(sector: string, only?: readonly string[]): Promise<CatalogRecord[]> {
      const wanted = manifests.filter(({ id }) => only?.includes(id) ?? true).flatMap(({ id, partitions }) => partitions.filter(reference => reference.sector === sector).map(({ part }) => partitionId(id, sector, part)))
      if (!wanted.length) return []
      const named = new Map((await partitions.find({ _id: { $in: wanted } }).toArray()).map(partition => [partition._id, partition]))
      const entries = new Map(wanted.flatMap(key => verifiedPartition(key, named.get(key)).entries.map(([id, digest]) => [id, digest] as const)))
      const found = await records.find({ layer: { $in: only?.filter(id => ids.includes(id)) ?? ids }, sector }).toArray()
      if (found.length !== entries.size) throw Error('Catalog sector is incomplete: ' + sector)
      return found.map(({ record }) => {
        if (recordDigest(record) !== entries.get(record.id)) throw Error('Catalog record is changed: ' + record.id)
        return record
      }).sort(byId)
    },
    /** Where the measured motion of a body is, the newest layer first. */
    ephemerides: (body: string) => [...manifests].reverse().flatMap(({ ephemerides = [] }) => ephemerides.filter(reference => reference.body === body)),
    /** The sectors that hold something, without reading it. */
    occupied: (sector: string) => manifests.some(({ partitions }) => partitions.some(reference => reference.sector === sector)),
  }
}
export type OpenRelease = Awaited<ReturnType<typeof openRelease>>
