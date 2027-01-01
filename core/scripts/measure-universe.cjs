// Measures the universe catalog in a new local database: node scripts/measure-universe.cjs. It needs the MongoDB of the tests.
const { randomUUID } = require('node:crypto')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri } = require('../test/local-auth-mongo.cjs')
const { migrateUniverse } = require('../dist/universe/baseline')
const { LIGHT_YEAR_M, SUN, translated } = require('../dist/universe/coordinates')
const { fictionDefinition, fictionRecipe } = require('../dist/universe/fiction')
const { universeResolver, epochAfter, resolverLimits } = require('../dist/universe/spatial')
const { universePublisher } = require('../dist/universe/store')
const { openUniverse } = require('../dist/universe/universe')

const percentile = (values, part) => +[...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * part))].toFixed(1)
const heap = () => { global.gc?.(); return Math.round(process.memoryUsage().heapUsed / 1e6) }
const timed = async work => { const start = performance.now(), value = await work(); return [performance.now() - start, value] }

async function main() {
  const database = 'salimon_measure_' + randomUUID().slice(0, 8), client = await new MongoClient(localAuthMongoUri()).connect(), db = client.db(database)
  try {
    await migrateUniverse({ mongodbUri: localAuthMongoUri(), mongodbDatabase: database })
    const publisher = universePublisher(db), { manifest } = await db.collection('universe_releases').findOne({ _id: 'universe-v1' })
    await publisher.publish({ ...manifest, id: 'universe-v2', recipe: fictionRecipe(fictionDefinition(manifest.layers)) })
    const universe = await openUniverse(db, await publisher.activate('universe-v2', 'universe-v1')), epoch = epochAfter({ day: 20_454, nanos: 0, scale: 'tt' }, 3.2e7), radius = 20 * LIGHT_YEAR_M
    const centers = Array.from({ length: 10 }, (_, index) => { const angle = index / 10 * 2 * Math.PI; return translated(SUN, [55 * Math.cos(angle), 55 * Math.sin(angle), 0].map(value => value * LIGHT_YEAR_M)) })
    for (const records of [resolverLimits.records, 100_000]) {
      const before = heap(), resolver = universeResolver(universe, { ...resolverLimits, records }), cold = [], warm = []
      let bodies = 0
      for (const center of centers) {
        const [took, { systems }] = await timed(() => resolver.systemsNear(center, radius, epoch))
        cold.push(took)
        for (const { id } of systems) bodies += (await resolver.motion(id)).records.length - 1
        warm.push((await timed(() => resolver.systemsNear(center, radius, epoch)))[0])
      }
      const from = centers[0], sweeps = []
      for (let index = 0; index < 20; index++) sweeps.push((await timed(() => resolver.sweep({ from, to: translated(from, [1e13, index * 1e12, 0]), start: epoch, end: epochAfter(epoch, 1e6), radiusM: 1e9 })))[0])
      console.log(JSON.stringify({ limitRecords: records, neighborhoods: centers.length, bodies, coldMs: [0.5, 0.95].map(part => percentile(cold, part)), warmMs: [0.5, 0.95].map(part => percentile(warm, part)), sweepMs: [0.5, 0.95].map(part => percentile(sweeps, part)), heapMb: heap() - before, cache: resolver.counts().systems }))
    }
    const { dataSize, indexSize, storageSize } = await db.stats()
    console.log(JSON.stringify({ dataBytes: dataSize, indexBytes: indexSize, storageBytes: storageSize, node: process.version, cpus: require('node:os').cpus().length, cpu: require('node:os').cpus()[0].model }))
  } finally { await db.dropDatabase(); await client.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
