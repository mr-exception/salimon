const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { test } = require('node:test')
const { MongoServerError, MongoServerSelectionError } = require('mongodb')
const { provisionIndexes } = require('../dist/index-preflight')
const { IndexError } = require('../dist/indexes')

const config = { mongodbUri: 'mongodb://operator:sentinel@db.example.invalid/', mongodbDatabase: 'salimon_test' }
const refused = () => Object.assign(Error('connect 192.0.2.1:27017 sentinel'), { code: 'ECONNREFUSED' })

/** Runs the preflight with stand-ins for the migrations and returns its log. */
async function run(t, stages, { signal = new AbortController().signal, pausesMs = [1, 1] } = {}) {
  const lines = []
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write
    t.mock.method(stream, 'write', (text, ...rest) => {
      if (!String(text).startsWith('{"time"')) return write.call(stream, text, ...rest)
      lines.push(text)
      return true
    })
  }
  const allowed = await provisionIndexes(config, signal, { stages, pausesMs })
  t.mock.restoreAll()
  assert.doesNotMatch(lines.join(''), /sentinel|operator|example\.invalid|192\.0\.2\.1/)
  const records = lines.map(line => JSON.parse(line))
  return { allowed, records, events: records.map(({ event, stage, attempt }) => `${event.replace('core.index_migration_', '')} ${stage} ${attempt}`) }
}

test('accounts come before characters, and an outage is tried again', async t => {
  let failures = 2
  const { allowed, events, records } = await run(t, [
    ['accounts', async given => { assert.equal(given, config); if (failures-- > 0) throw refused() }],
    ['characters', async () => undefined]])
  assert.equal(allowed, true)
  assert.deepEqual(events, ['started accounts 1', 'retry accounts 1', 'started accounts 2', 'retry accounts 2', 'started accounts 3', 'completed accounts 3',
    'started characters 1', 'completed characters 1'])
  assert.deepEqual([records[1].level, records[1].category, records[1].retryInMs], ['warn', 'connection_refused', 1])
})

test('an outage that lasts ends the attempts and never reaches the next migration', async t => {
  const { allowed, events, records } = await run(t, [
    ['accounts', async () => { throw refused() }], ['characters', () => assert.fail('must not run')]])
  assert.equal(allowed, false)
  assert.equal(events.filter(event => event.startsWith('started')).length, 3)
  assert.deepEqual([events.at(-1), records.at(-1).level, records.at(-1).category], ['failed accounts 3', 'error', 'connection_refused'])
})

test('a failure that needs the operator is not tried again and names its index', async t => {
  for (const [code, category] of [[13, 'database_permission_denied'], [18, 'database_authentication_failed'], [85, 'database_index_conflict'],
    [86, 'database_index_conflict'], [11000, 'duplicate_key'], [1, 'unexpected_error']]) {
    const error = new IndexError('accounts', 'v7_unverified_expiry', new MongoServerError({ message: 'sentinel', code }))
    const { allowed, events, records } = await run(t, [['accounts', async () => { throw error }]])
    assert.equal(allowed, false)
    assert.deepEqual(events, ['started accounts 1', 'failed accounts 1'])
    assert.deepEqual([records[1].category, records[1].collection, records[1].index], [category, 'accounts', 'v7_unverified_expiry'])
  }
})

test('a replica set without an answer or a primary is an outage', async t => {
  const elections = [new MongoServerSelectionError('sentinel', { servers: new Map() }), new MongoServerError({ message: 'sentinel', code: 11602 }),
    Object.assign(Error('sentinel'), { name: 'MongooseServerSelectionError' })]
  const { allowed, records } = await run(t, [['accounts', async () => { if (elections.length) throw elections.shift() }]], { pausesMs: [1, 1, 1] })
  assert.equal(allowed, true)
  assert.deepEqual(records.filter(({ level }) => level === 'warn').map(({ category }) => category),
    ['server_selection_failed', 'no_writable_primary', 'server_selection_failed'])
})

test('a stop ends the wait and the running migration without a failure', async t => {
  const waiting = new AbortController()
  const pending = run(t, [['accounts', async () => { throw refused() }]], { signal: waiting.signal, pausesMs: [60_000] })
  await delay(20)
  waiting.abort()
  assert.deepEqual((await pending).events, ['started accounts 1', 'retry accounts 1'])

  const running = new AbortController()
  const { allowed, events } = await run(t, [['accounts', async (_, signal) => { running.abort(); signal.throwIfAborted() }],
    ['characters', () => assert.fail('must not run')]], { signal: running.signal })
  assert.deepEqual([allowed, events], [false, ['started accounts 1']])
})
