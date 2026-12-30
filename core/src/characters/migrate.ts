import { MongoClient } from 'mongodb'
import { loadConfig, type CoreConfig } from '../config'
import { logCommandFailure } from '../log'
import { applyLifecycleIndexes } from './run-persistence'

/** An aborted signal closes the connection, which ends the running command. */
export async function migrateCharacters({ mongodbUri, mongodbDatabase }: Pick<CoreConfig, 'mongodbUri' | 'mongodbDatabase'>, signal?: AbortSignal) {
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  const close = () => { void client.close().catch(() => undefined) }
  signal?.addEventListener('abort', close, { once: true })
  try {
    await applyLifecycleIndexes(client.db(mongodbDatabase), signal)
  } finally {
    signal?.removeEventListener('abort', close)
    await client.close()
  }
}

if (require.main === module) void (async () => migrateCharacters(loadConfig(process.env)))().catch(error => {
  logCommandFailure('core.character_lifecycle_index_migration_failed', error, { component: 'core', command: 'character_migration' })
  process.exitCode = 1
})
