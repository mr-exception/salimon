import { MongoClient, type Db } from 'mongodb'
import { loadConfig, type CoreConfig } from '../config'
import { logCommandFailure } from '../log'
import { approvedWorlds } from '../world/catalog'
import { openWorldRegistry } from '../world/registry'
import { AWAKENING, awakeningRecords } from './awakening'
import { applyImportIndexes } from './imports/jobs'
import { applyNeighborhoodIndexes } from './neighborhoods'
import { applyPoolIndexes } from './pool'
import { activeRelease, applyUniverseIndexes, universePublisher, type LayerInput } from './store'

/** The systems and worlds that Core already ships. Later releases keep this layer as it is. */
export async function baselineLayer(): Promise<LayerInput> {
  const { worlds } = await openWorldRegistry(approvedWorlds)
  return { id: 'awakening-v1', kind: 'published', models: [],
    sources: [{ id: AWAKENING.id, release: 'v1', query: null, artifacts: [AWAKENING.recipeDigest], retrievedAt: null, attribution: 'Salimon, authored and fictional', use: 'authored' }],
    records: awakeningRecords(worlds) }
}

/** Put the bundled worlds into the catalog. It activates them only where no release was active, so it never replaces one. */
export async function publishBaseline(db: Db) {
  const publisher = universePublisher(db), layer = await publisher.stageLayer(await baselineLayer())
  await publisher.publish({ schema: 1, id: 'universe-v1', layers: [layer], recipe: null })
  return await activeRelease(db) ?? publisher.activate('universe-v1', null)
}

/** An aborted signal closes the connection, which ends the running command. */
export async function migrateUniverse({ mongodbUri, mongodbDatabase }: Pick<CoreConfig, 'mongodbUri' | 'mongodbDatabase'>, signal?: AbortSignal) {
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  const close = () => { void client.close().catch(() => undefined) }
  signal?.addEventListener('abort', close, { once: true })
  try {
    const db = client.db(mongodbDatabase)
    await applyUniverseIndexes(db, signal)
    await applyImportIndexes(db, signal)
    await applyNeighborhoodIndexes(db, signal)
    await applyPoolIndexes(db, signal)
    await publishBaseline(db)
  } finally {
    signal?.removeEventListener('abort', close)
    await client.close()
  }
}

if (require.main === module) void (async () => migrateUniverse(loadConfig(process.env)))().catch(error => {
  logCommandFailure('core.universe_migration_failed', error, { component: 'core', command: 'universe_migration' })
  process.exitCode = 1
})
