import { MongoClient, type Db } from 'mongodb'
import { loadConfig } from '../config'
import { log, logCommandFailure } from '../log'
import { fictionDefinition, fictionRecipe } from './fiction'
import { activeRelease, openRelease, universePublisher } from './store'

/** Make the next release from the active one: with staged layers of imports, and with the recipe for everything that no layer has. A recipe never changes once it is active, so layers
 * that should keep fictional systems away from real ones have to come with it or before it. */
export async function releaseUniverse(db: Db, name: string, layerIds: readonly string[]) {
  const active = await activeRelease(db)
  if (!active) throw Error('Run migrate:universe first')
  if (active.release === name) return active
  const { manifest } = (await db.collection<{ _id: string; manifest: Parameters<ReturnType<typeof universePublisher>['publish']>[0] }>('universe_releases').findOne({ _id: active.release }))!
  await openRelease(db, active)
  const staged = await db.collection<{ _id: string; digest: string; status: string }>('universe_layers').find({ _id: { $in: [...layerIds] }, status: 'complete' }).toArray()
  const layers = [...manifest.layers, ...layerIds.map(id => {
    const layer = staged.find(({ _id }) => _id === id)
    if (!layer) throw Error('No complete layer ' + id)
    return { id, digest: layer.digest }
  })]
  const publisher = universePublisher(db)
  await publisher.publish({ schema: 1, id: name, layers, recipe: manifest.recipe ?? fictionRecipe(fictionDefinition(layers)) })
  return publisher.activate(name, active.release)
}

async function main() {
  const [name, ...layers] = process.argv.slice(2)
  if (!name) throw Error('Use: <name of the release> [staged layer ...]')
  const { mongodbUri, mongodbDatabase } = loadConfig(process.env), client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  try {
    const { release, digest, sequence } = await releaseUniverse(client.db(mongodbDatabase), name, layers)
    log('info', 'core.universe_released', { release, digest, sequence })
  } finally { await client.close() }
}
if (require.main === module) void main().catch(error => {
  logCommandFailure('core.universe_release_failed', error, { component: 'core', command: 'universe_release' })
  process.exitCode = 1
})
