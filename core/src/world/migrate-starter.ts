import { MongoClient } from 'mongodb'
import { loadConfig } from '../config'
import { migrateStarterWorld } from './starter-migration'

async function migrate() {
  const { mongodbUri, mongodbDatabase } = loadConfig(process.env)
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  try {
    const outcome = await migrateStarterWorld(client.db(mongodbDatabase), 10_000)
    process.stdout.write(JSON.stringify({ level: 'info', event: 'core.starter_world_migration', outcome }) + '\n')
  } finally {
    await client.close()
  }
}

void migrate().catch(() => {
  process.stderr.write('{"level":"error","event":"core.starter_world_migration_failed"}\n')
  process.exitCode = 1
})
