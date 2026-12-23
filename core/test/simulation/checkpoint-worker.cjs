const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { BSON, MongoClient } = require('mongodb')
const { openCheckpointedSimulation } = require('../../dist/simulation/runtime')
const { openWorldCatalog } = require('../../dist/world/catalog')
const { localAuthMongoUri } = require('../local-auth-mongo.cjs')

const id = 'fixture:checkpoint'
const limits = { pulseMs: 5, leaseMs: 90_000, heartbeatMs: 45_000, ioTimeoutMs: 2_000, clockGapMs: 40_000,
  regions: 2, catchUpSteps: 10_000, tickDebt: 10_000, queuedCommands: 8, pendingEffects: 8, snapshotEveryTicks: 10_000 }
const initial = { inventory: 0, alive: true, offset: 0, transient: false }
const pack = value => Buffer.from(JSON.stringify(value)).toString('base64')
const unpack = value => JSON.parse(Buffer.from(value, 'base64').toString('utf8'))

function physicalFixture(db, hook = async () => {}) {
  const custody = db.collection('fixture_durable_custody')
  return {
    id,
    domain: {
      step(state, _context, commands) {
        const effects = commands.filter(entry => entry.command.kind !== 'move')
          .map(({ command }) => ({ entities: ['pilot'], payload: command }))
        return { state: { ...state, offset: state.offset + 1, transient: true }, effects }
      },
    },
    checkpoint: {
      initialState: initial,
      capture(state) {
        return [
          { kind: 'ships', name: 'scout', payload: pack({ alive: state.alive }) },
          { kind: 'characters', name: 'pilot', payload: pack({ inventory: state.inventory }) },
          { kind: 'planetary-regions', name: 'site', payload: pack({ offset: state.offset }) },
          { kind: 'scheduler', name: 'owner', payload: pack({}) },
        ]
      },
      restore(chunks) {
        const state = Object.assign({ transient: false }, ...chunks.map(chunk => unpack(chunk.payload)))
        assert.equal(typeof state.alive, 'boolean')
        assert.ok(Number.isSafeInteger(state.inventory) && state.inventory >= 0)
        assert.ok(Number.isSafeInteger(state.offset) && state.offset >= 0)
        return state
      },
      clearTransient(state) { return { ...state, transient: false } },
      apply(state, payload) { return { ...state, ...JSON.parse(payload) } },
      async advance(state, physical, activation) {
        // This fixture has no offline movement. The stationary pose is safe at the later activation tick.
        assert.ok(BigInt(physical.tick) <= BigInt(activation.tick))
        return state
      },
      async validate(state, _tick, session) {
        const current = await custody.findOne({ _id: 'pilot' }, { session })
        assert.equal(state.inventory, current?.inventory ?? 0)
        assert.equal(state.alive, current?.alive ?? true)
        assert.equal(state.transient, false)
      },
    },
    identity(command) {
      return { scope: 'pilot', operationId: command.id,
        intentDigest: createHash('sha256').update(command.kind).digest('hex') }
    },
    async commit(_context, command, session) {
      const current = await custody.findOne({ _id: 'pilot' }, { session }) ?? { inventory: 0, alive: true }
      if (!current.alive || command.kind === 'reject') return { kind: 'rejected', receipt: 'rejected' }
      const updated = command.kind === 'transfer'
        ? { inventory: current.inventory + 2, alive: true }
        : { inventory: current.inventory, alive: false }
      await custody.updateOne({ _id: 'pilot' }, { $set: updated, $inc: { commits: 1 } }, { upsert: true, session })
      await hook(command, session)
      return { kind: 'committed', receipt: 'committed', recovery: JSON.stringify(updated) }
    },
    async publish() {},
  }
}

async function start(db, clock, activation = '0', hook, regions = value => [value]) {
  const catalog = await openWorldCatalog()
  const publication = catalog.publication()
  const epoch = catalog.requireSource(publication).referenceEpoch
  return openCheckpointedSimulation(db, publication, { epoch, liveTick: activation, monotonicNs: clock() },
    limits, regions(physicalFixture(db, hook)), clock)
}

if (require.main === module) {
  const client = new MongoClient(localAuthMongoUri(process.argv[2]), { serverSelectionTimeoutMS: 3_000 })
  const db = client.db(process.argv[3])
  let time = 0n
  start(db, () => time, process.argv[4], async (command, session) => {
    if (command.id === 'uncommitted') {
      process.send({ write: 'uncommitted', session: BSON.EJSON.stringify(session.id) })
      await new Promise(() => {})
    }
  }).then(runtime => {
    process.on('message', command => {
      runtime.admit(id, command, ['pilot'])
      time += 16_666_667n
      runtime.advance()
      const poll = setInterval(() => {
        runtime.advance()
        const status = runtime.metrics()[id]
        if (status.pendingEffects || status.queuedCommands) return
        clearInterval(poll)
        process.send('settled')
      }, 10)
    })
    process.send('ready')
  }).catch(error => {
    process.send({ error: error.message })
    process.exitCode = 1
    return client.close()
  })
}

module.exports = { id, start, pack, unpack, limits, physicalFixture }
