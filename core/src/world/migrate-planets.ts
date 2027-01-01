import { MongoClient } from 'mongodb'
import { loadConfig } from '../config'
import { log, logCommandFailure } from '../log'
import { addPlanets, removePlanets } from './planet-migration'

/** Usage: node dist/world/migrate-planets.js add|remove */
async function migrate() {
  const direction = process.argv[2]
  if (process.argv.length !== 3 || direction !== 'add' && direction !== 'remove') throw Error('Usage: node dist/world/migrate-planets.js add|remove')
  const { mongodbUri, mongodbDatabase } = loadConfig(process.env)
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  try {
    const outcome = await (direction === 'add' ? addPlanets : removePlanets)(client.db(mongodbDatabase))
    log('info', 'core.planet_migration', { direction, outcome })
  } finally {
    await client.close()
  }
}

void migrate().catch(error => {
  logCommandFailure('core.planet_migration_failed', error, { component: 'core', command: 'planet_migration' })
  process.exitCode = 1
})
