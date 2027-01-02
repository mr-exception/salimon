// What a running world feels while Core prepares ten planets beside it. Needs the local MongoDB of the tests: npm run build && npm run measure:pool
const { availableParallelism, cpus } = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { online } = require('../test/online/fixture.cjs')
const { localAuthMongoUri } = require('../test/local-auth-mongo.cjs')
const { migrateUniverse } = require('../dist/universe/baseline')
const { fictionDefinition, fictionRecipe } = require('../dist/universe/fiction')
const { poolCounts, preparations } = require('../dist/universe/preparer')
const { startPreparer } = require('../dist/universe/preparer-thread')
const { universePublisher } = require('../dist/universe/store')

const cleanups = [], quantile = (values, part) => +values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * part))].toFixed(1)
void (async () => {
  try {
    const world = await online({ after: cleanup => cleanups.push(cleanup) }), { db, mongodbDatabase } = world
    await migrateUniverse({ mongodbUri: localAuthMongoUri(), mongodbDatabase })
    const publisher = universePublisher(db), { manifest } = await db.collection('universe_releases').findOne({ _id: 'universe-v1' })
    await publisher.publish({ ...manifest, id: 'universe-v2', recipe: fictionRecipe(fictionDefinition(manifest.layers)) })
    await publisher.activate('universe-v2', 'universe-v1')
    const core = await world.start(), account = await world.account('Walker'), client = await core.connect(await account.login())
    await client.ask({ kind: 'provision' })
    await client.ask({ kind: 'enter' })
    /** Walk until `done`, and see how soon Core answers and how well it keeps its time. */
    async function observe(name, done) {
      const answers = [], ages = [], writes = [], lags = [], began = performance.now()
      for (let turn = 0; !await done(performance.now() - began); turn++) {
        const at = performance.now(), { status } = await client.ask({ kind: 'move', x: turn % 2, y: 0 })
        if (status !== 'accepted') throw Error('A step was refused: ' + status)
        answers.push(performance.now() - at)
        for (const { checkpointAgeMs, checkpointWriteMs, lagTicks } of Object.values(core.simulation.metrics())) { ages.push(checkpointAgeMs); writes.push(checkpointWriteMs); lags.push(Number(lagTicks)) }
        await delay(20)
      }
      console.log(JSON.stringify({ name, seconds: Math.round((performance.now() - began) / 1000), ready: core.simulation.ready(), steps: answers.length, answerMs: { p50: quantile(answers, 0.5), p95: quantile(answers, 0.95), p99: quantile(answers, 0.99), most: quantile(answers, 1) },
        oldestCheckpointMs: Math.round(Math.max(...ages)), slowestCheckpointWriteMs: Math.round(Math.max(...writes)), lagTicks: { p99: quantile(lags, 0.99), most: Math.max(...lags) }, rssMb: Math.round(process.memoryUsage().rss / 1e6) }))
    }
    console.log(JSON.stringify({ host: cpus()[0].model, cores: availableParallelism(), node: process.version }))
    await observe('alone', async ms => ms > 15_000)
    const preparer = startPreparer({ uri: localAuthMongoUri(), database: mongodbDatabase, settings: { open: 10, prepared: 10, concurrent: 10 } })
    cleanups.push(() => preparer.close())
    let next = 0, full = false
    await observe('beside ten preparations', async ms => { if (ms > next) { next = ms + 500; full = (await poolCounts(db)).prepared.ready === 10 } return full || ms > 150_000 })
    const times = (await preparations(db).find({ state: 'ready' }).toArray()).map(({ durationMs }) => durationMs)
    console.log(JSON.stringify({ prepared: times.length, preparationMs: { p50: quantile(times, 0.5), most: Math.max(...times) }, counts: await poolCounts(db).then(({ prepared, preparations }) => ({ prepared, preparations })) }))
  } finally { for (const cleanup of cleanups.reverse()) await cleanup() }
})().catch(error => { console.error(error); process.exitCode = 1 })
