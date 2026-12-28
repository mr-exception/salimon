const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { healthLog } = require('../dist/health-log')

const running = { tick: '0', fence: 1, ready: true, accepting: true, lagTicks: '0', queuedCommands: 0, pendingEffects: 0, reason: null,
  checkpointAgeMs: 2000.4, checkpointWriteMs: 31.6, checkpointFailedAttempts: 0, blockedAdmissions: 0, durableWatermark: '7', restoredTick: '0', reconciliationMs: 12 }

/** A Core whose clock moves only by `pass`. Change `core` to make it fail. */
function fixture(t, sources = {}) {
  const records = [], core = { databaseReady: true, ready: true, regions: { 'region:a': { ...running } }, mail: { worker: 'running', sqs: 'running' }, probes: 0, reads: 0 }
  let time = 0
  t.mock.timers.enable({ apis: ['setInterval'] })
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write
    t.mock.method(stream, 'write', function (line, ...rest) {
      if (typeof line !== 'string' || !line.startsWith('{"time"')) return write.call(stream, line, ...rest)
      records.push({ ...JSON.parse(line), stream: stream === process.stdout ? 'stdout' : 'stderr' })
      return true
    })
  }
  const health = healthLog({
    database: async () => { core.probes++; return core.databaseReady },
    simulation: { ready: () => core.ready, metrics: () => { core.reads++; return core.regions } },
    mail: () => core.mail, ...sources,
  }, () => time)
  const written = () => records.filter(({ event }) => event === 'core.health').length
  const advance = seconds => {
    time += seconds * 1000
    t.mock.timers.tick(seconds * 1000)
  }
  return { core, health, records,
    /** Pass one interval and wait for its record. */
    async pass(seconds) {
      const before = written(), deadline = performance.now() + 5000
      advance(seconds)
      while (written() === before) {
        assert.ok(performance.now() < deadline, 'No record was written')
        await delay(1)
      }
      return records.at(-1)
    },
    /** Pass time in which no record may come. */
    async passQuietly(seconds) {
      const before = written()
      advance(seconds)
      await delay(50)
      assert.equal(written(), before)
    } }
}

test('a healthy Core logs one bounded record in each interval, with measured rates', async t => {
  const { core, health, records, pass } = fixture(t)
  health.start(60)
  health.start(60)
  assert.equal(records.length, 0)
  core.regions['region:a'] = { ...running, tick: '3576', lagTicks: '4', queuedCommands: 2, pendingEffects: 1 }
  const { time, process: usage, container, uptimeSeconds, ...record } = await pass(60)
  assert.deepEqual(record, { level: 'info', stream: 'stdout', event: 'core.health', seconds: 60, database: 'ready',
    simulation: { ready: true, regionCount: 1, regions: [{ id: 'region:a', ready: true, ticksPerSecond: 59.6, lagTicks: 4, queuedCommands: 2, pendingEffects: 1,
      checkpointAgeMs: 2000, checkpointWriteMs: 32, checkpointFailures: 0, newCheckpointFailures: 0, blockedAdmissions: 0, recoveryMs: 12 }] },
    mail: { worker: 'running', sqs: 'running' } })
  for (const value of Object.values(usage)) assert.ok(Number.isFinite(value) && value >= 0)
  assert.ok(usage.rssBytes > usage.heapUsedBytes)
  assert.ok(!container || container.memoryBytes > 0)
  await pass(60)
  assert.equal(records.length, 2)
  // One question to the database for each record, however many ticks passed.
  assert.equal(core.probes, 2)
  assert.equal(core.reads, 3)
})

test('each fault is named and shows its numbers, and the next good record is calm again', async t => {
  const { core, health, pass } = fixture(t)
  health.start(60)
  core.regions['region:a'] = { ...running, tick: '600', lagTicks: '3000', checkpointAgeMs: 14_000, checkpointFailedAttempts: 2 }
  const late = await pass(60)
  assert.deepEqual([late.level, late.stream, late.degraded], ['warn', 'stderr', ['checkpoint']])
  assert.deepEqual([late.simulation.regions[0].ticksPerSecond, late.simulation.regions[0].lagTicks, late.simulation.regions[0].newCheckpointFailures], [10, 3000, 2])

  Object.assign(core, { databaseReady: false, ready: false, mail: { worker: 'degraded' } })
  core.regions['region:a'] = { ...running, tick: '600', ready: false, reason: 'checkpoint', checkpointFailedAttempts: 2 }
  const stopped = await pass(60)
  assert.deepEqual(stopped.degraded, ['database', 'simulation', 'mail'])
  assert.deepEqual([stopped.database, stopped.simulation.ready, stopped.simulation.regions[0].reason, stopped.simulation.regions[0].ticksPerSecond],
    ['unavailable', false, 'checkpoint', 0])

  Object.assign(core, { databaseReady: true, ready: true, mail: { worker: 'running' }, regions: { 'region:a': { ...running, tick: '4200', checkpointFailedAttempts: 2 } } })
  const good = await pass(60)
  assert.deepEqual([good.level, good.degraded, good.simulation.regions[0].ticksPerSecond], ['info', undefined, 60])
})

test('what is not there is left out, and nothing is invented for it', async t => {
  const { core, health, pass } = fixture(t)
  core.mail = {}
  const { checkpointAgeMs, checkpointWriteMs, checkpointFailedAttempts, reconciliationMs, blockedAdmissions, durableWatermark, restoredTick, ...plain } = running
  health.start(60)
  core.regions = { 'region:new': { ...plain, lagTicks: 'sentinel' } }
  const record = await pass(60)
  assert.equal(record.level, 'info')
  assert.equal('mail' in record, false)
  assert.deepEqual(record.simulation.regions, [{ id: 'region:new', ready: true, queuedCommands: 0, pendingEffects: 0 }])
})

test('a Core without the game has no simulation in its record', async t => {
  const { health, pass } = fixture(t, { simulation: undefined })
  health.start(60)
  const record = await pass(60)
  assert.equal('simulation' in record, false)
  assert.equal(record.level, 'info')
})

test('a source that fails is named without its text, logged once an hour, and stops nothing', async t => {
  const fail = () => { throw Error('sentinel mongodb://user:secret@host player@sentinel.test') }
  const { health, records, pass } = fixture(t, { database: async () => fail(), simulation: { ready: fail, metrics: fail }, mail: fail })
  health.start(60)
  for (let minute = 0; minute < 5; minute++) await pass(60)
  assert.deepEqual(records.map(({ event }) => event).sort(), [...Array(5).fill('core.health'), ...Array(3).fill('core.health_source_failed')])
  const last = records.at(-1)
  assert.deepEqual(last.missing, ['database', 'simulation', 'mail'])
  assert.ok(last.process.rssBytes > 0)
  assert.doesNotMatch(JSON.stringify(records), /sentinel|secret/)
})

test('a record holds a bounded part of a large world and only known fields', async t => {
  const { core, health, pass } = fixture(t)
  core.regions = Object.fromEntries(Array.from({ length: 500 }, (_, index) => ['region:' + index, { ...running, characterId: 'sentinel', url: 'https://sentinel' }]))
  health.start(60)
  const record = await pass(60)
  assert.deepEqual([record.simulation.regionCount, record.simulation.regions.length], [500, 8])
  assert.ok(JSON.stringify(record).length < 4096)
  assert.doesNotMatch(JSON.stringify(record), /sentinel/)
})

test('an interval of 0 turns it off, and a stop ends it, also while a record waits', async t => {
  const off = fixture(t)
  off.health.start(0)
  await off.passQuietly(7200)
  assert.deepEqual([off.records.length, off.core.probes], [0, 0])
  t.mock.reset()

  let answer
  const { health, records, passQuietly } = fixture(t, { database: () => new Promise(resolve => { answer = resolve }) })
  health.start(60)
  await passQuietly(60)
  const first = answer
  // A database that does not answer holds one record, not one for each interval.
  await passQuietly(600)
  assert.equal(answer, first)
  health.stop()
  answer(false)
  await passQuietly(60)
  health.start(60)
  await passQuietly(600)
  assert.equal(records.length, 0)
})

test('the timer does not keep the process alive', () => {
  const { status, signal } = spawnSync(process.execPath, ['-e',
    `require(${JSON.stringify(join(__dirname, '../dist/health-log'))}).healthLog({ database: async () => true, mail: () => ({}) }).start(60)`], { timeout: 20_000 })
  assert.deepEqual([status, signal], [0, null])
})
