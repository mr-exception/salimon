import { MongoClient } from 'mongodb'
import { loadConfig } from '../config'
import { logCommandFailure } from '../log'
import { applyLifecycleIndexes } from './run-persistence'

async function migrate() {
  const { mongodbUri, mongodbDatabase } = loadConfig(process.env)
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  try {
    await applyLifecycleIndexes(client.db(mongodbDatabase))
  } finally {
    await client.close()
  }
}

void migrate().catch(error => {
  logCommandFailure('core.character_lifecycle_index_migration_failed', error)
  process.exitCode = 1
})
