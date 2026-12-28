import { MongoClient } from 'mongodb'
import { loadConfig } from '../config'
import { log, logCommandFailure } from '../log'
import { migrateStarterWorld } from './starter-migration'

async function migrate() {
  const { mongodbUri, mongodbDatabase } = loadConfig(process.env)
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  try {
    const outcome = await migrateStarterWorld(client.db(mongodbDatabase), 10_000)
    log('info', 'core.starter_world_migration', { outcome })
  } finally {
    await client.close()
  }
}

void migrate().catch(error => {
  logCommandFailure('core.starter_world_migration_failed', error, { component: 'core', command: 'world_migration' })
  process.exitCode = 1
})
