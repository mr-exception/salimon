import { isDeepStrictEqual } from 'node:util'
import type { Connection, IndexDefinition, IndexOptions } from 'mongoose'

/** The driver's own message never reaches the log, so this names the index that MongoDB refused. */
export class IndexError extends Error {
  constructor(readonly collection: string, readonly index: string, cause: unknown) {
    super(`Cannot create index ${index} in ${collection}`, { cause })
  }
}

/** Mongoose brings its own copy of the driver, so this takes a collection of either. */
interface IndexedCollection<Key, Options> {
  readonly collectionName: string
  createIndex(key: Key, options: Options): Promise<unknown>
}

/** Accepts an index that already exists as defined, and never drops or changes one. */
export async function createIndex<Key, Options extends { name?: string }>(collection: IndexedCollection<Key, Options>,
  key: Key, options: Options, signal?: AbortSignal) {
  signal?.throwIfAborted()
  try { await collection.createIndex(key, options) } catch (error) {
    throw new IndexError(collection.collectionName, String(options.name), error)
  }
}

type Database = NonNullable<Connection['db']>
interface IndexedModel {
  readonly collection: { readonly collectionName: string }
  readonly schema: { indexes(): [IndexDefinition, IndexOptions][] }
}

/** Creates the missing collections and indexes of these models. Existing ones are kept as they are. */
export async function applySchemaIndexes(db: Database, models: readonly IndexedModel[], signal?: AbortSignal) {
  // Not through the models: Mongoose holds their commands back while the connection is lost.
  for (const { collection: { collectionName }, schema } of models) {
    signal?.throwIfAborted()
    await db.createCollection(collectionName)
    for (const [key, options] of schema.indexes()) {
      await createIndex(db.collection(collectionName), key as Record<string, 1 | -1>, options as { name: string }, signal)
    }
  }
}

/** Refuses a database that is not a writable primary or lacks an index of these models. */
export async function verifySchemaIndexes(db: Database, models: readonly IndexedModel[], subject: string) {
  const hello = await db.command({ hello: 1 })
  if (!hello.setName || hello.isWritablePrimary !== true) {
    throw Object.assign(Error('Writable account replica unavailable'), { code: hello.setName ? 'NO_WRITABLE_PRIMARY' : 'NOT_REPLICA_SET' })
  }
  for (const { collection: { collectionName }, schema } of models) {
    const installed = await db.collection(collectionName).listIndexes().toArray()
    for (const [key, expected] of schema.indexes()) {
      const actual = installed.find(index => index.name === expected.name)
      if (!actual || !isDeepStrictEqual(Object.entries(actual.key as object), Object.entries(key)) ||
          !!actual.unique !== !!expected.unique || !!actual.sparse !== !!expected.sparse ||
          actual.expireAfterSeconds !== expected.expireAfterSeconds || actual.partialFilterExpression) {
        // Both names are fixed in the schemas.
        throw Object.assign(Error(`${subject} schema requires explicit provisioning of ${expected.name} in ${collectionName}`),
          { code: 'SCHEMA_OUTDATED' })
      }
    }
  }
}
