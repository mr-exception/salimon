import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Db } from 'mongodb'
import { shipTransaction } from '../ship/ship-custody'
import { approvedWorlds } from './catalog'
import { registryReference, type WorldRegistry } from './registry'

/** The one read that it takes, so that the database of any owner of a connection will do. */
export interface Readable { collection(name: string): { findOne(filter: object): Promise<unknown> } }

const majority = { writeConcern: shipTransaction.writeConcern }, sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const bundled = new Set(approvedWorlds.bundles.flatMap(({ world, motion, environment, station }) => [world, motion, environment, ...station ? [station] : []].map(({ file }) => file)))

/** The documents of every planet: those of this build from its folder, and those of planets that an owner opened later from the database. Whoever opens them checks their digests. */
export const databaseDocuments = (db: Readable) => async (file: string): Promise<string> => {
  if (bundled.has(file)) return readFile(join(__dirname, 'publications', file), 'utf8')
  const stored = await db.collection('world_documents').findOne({ _id: file }) as { text: string } | null
  if (!stored) throw Error('Missing publication ' + file)
  return stored.text
}

/** A registry that an owner made, if the database has just the one that is asked for. */
export async function storedRegistry(db: Readable, identity: unknown): Promise<WorldRegistry | undefined> {
  const { revision } = (identity ?? {}) as { revision?: unknown }
  const stored = typeof revision === 'string' ? await db.collection('world_registries').findOne({ _id: revision }) as { registry: WorldRegistry } | null : null
  return stored && isDeepStrictEqual(registryReference(stored.registry), identity) ? stored.registry : undefined
}

/** Keep a registry with its new documents. Both only ever get added, and the same name always means the same content. */
export async function storeRegistry(db: Db, registry: WorldRegistry, files: Readonly<Record<string, string>>, now: Date) {
  const documents = db.collection<{ _id: string; digest: string; text: string; storedAt: Date }>('world_documents'), registries = db.collection<{ _id: string; registry: WorldRegistry; storedAt: Date }>('world_registries')
  for (const [file, text] of Object.entries(files)) {
    await documents.updateOne({ _id: file }, { $setOnInsert: { digest: sha256(text), text, storedAt: now } }, { upsert: true, ...majority })
    if ((await documents.findOne({ _id: file }))?.text !== text) throw Error('Another publication has this name: ' + file)
  }
  await registries.updateOne({ _id: registry.revision }, { $setOnInsert: { registry, storedAt: now } }, { upsert: true, ...majority })
  if (!await storedRegistry(db, registryReference(registry))) throw Error('Another registry has this name: ' + registry.revision)
}

/** These planets in this order as one registry. The approved ones keep their name. */
export function registryOf(bundles: WorldRegistry['bundles'], known: readonly WorldRegistry[]): WorldRegistry {
  const before = known.find(registry => isDeepStrictEqual(registry.bundles, bundles))
  return before ?? { version: 1, revision: 'salimon-planets-' + registryReference({ version: 1, revision: '', bundles }).digest.slice(0, 24), bundles }
}
