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
