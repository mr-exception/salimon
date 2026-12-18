import { MongoClient } from 'mongodb'
import { loadConfig } from '../config'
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

void migrate().catch(() => {
  process.stderr.write('{"level":"error","event":"core.character_lifecycle_index_migration_failed"}\n')
  process.exitCode = 1
})
