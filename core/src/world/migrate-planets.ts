import { MongoClient } from 'mongodb'
import { loadConfig } from '../config'
import { log, logCommandFailure } from '../log'
import { closePlanet, openPlanet } from '../universe/opening'
import { places } from '../universe/pool'
import { addPlanets, removePlanets } from './planet-migration'

const usage = 'Usage: node dist/world/migrate-planets.js add|remove, or prepared, or open|close <region>'
/** The approved planets come and go together. Each prepared one is opened by its name, which `prepared` lists. */
async function migrate() {
  const [direction, regionId] = process.argv.slice(2), one = direction === 'open' || direction === 'close'
  if (!['add', 'remove', 'prepared', 'open', 'close'].includes(direction!) || process.argv.length !== (one ? 4 : 3)) throw Error(usage)
  const { mongodbUri, mongodbDatabase } = loadConfig(process.env)
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  try {
    const db = client.db(mongodbDatabase)
    if (direction === 'prepared') {
      for (const { regionId, bodyId, checkedAt } of await places(db).find({ place: 'prepared', state: 'ready' }).sort({ readyAt: 1 }).toArray()) log('info', 'core.prepared_planet', { regionId, bodyId, checkedAt })
      return
    }
    const outcome = await (direction === 'open' ? openPlanet(db, regionId!) : direction === 'close' ? closePlanet(db, regionId!) : direction === 'add' ? addPlanets(db) : removePlanets(db))
    log('info', 'core.planet_migration', { direction, ...(regionId && { regionId }), outcome })
  } finally {
    await client.close()
  }
}

void migrate().catch(error => {
  logCommandFailure('core.planet_migration_failed', error, { component: 'core', command: 'planet_migration' })
  process.exitCode = 1
})
