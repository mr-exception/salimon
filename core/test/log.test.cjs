const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { ServiceUnavailableException } = require('@nestjs/common')
const { MongoServerError } = require('mongodb')
const { turnstileValidator } = require('../dist/auth/turnstile')
const { describeError, log, occasionalLog } = require('../dist/log')
const { RegionScheduler } = require('../dist/simulation/scheduler')

const validateHostname = () => turnstileValidator(async () => null, async () => true, '')
const thrown = action => { try { action() } catch (error) { return error } }
/** Every record that `action` logs. */
async function logged(t, action) {
  const lines = []
  const mocks = [process.stdout, process.stderr].map(stream => t.mock.method(stream, 'write', line => { lines.push(line); return true }))
  try { await action() } finally { mocks.forEach(mock => mock.mock.restore()) }
  return lines.filter(line => typeof line === 'string' && line.startsWith('{"time"')).map(line => JSON.parse(line))
}

test('an error of Core names its message and its line in the TypeScript source', () => {
  const { name, message, at } = describeError(thrown(validateHostname))
  assert.deepEqual({ name, message }, { name: 'Error', message: 'Invalid Turnstile hostname' })
  const [, file, line] = /^(src\/auth\/turnstile\.ts):(\d+)$/.exec(at[0])
  assert.match(readFileSync(join(__dirname, '..', file), 'utf8').split('\n')[line - 1], /Invalid Turnstile hostname/)
})

test('what others wrote stays out: messages, paths, addresses and odd codes', () => {
  const secret = 'sentinel mongodb://user:secret@host'
  const foreign = Object.assign(Error(secret + '\n    at sentinel (/sentinel/file.js:1:1)', { cause: new MongoServerError({ code: 11000, codeName: 'DuplicateKey', message: secret }) }),
    { code: 'sentinel-code', path: secret, address: secret })
  const parsing = thrown(() => JSON.parse('sentinel'))
  const own = thrown(validateHostname)
  own.message = 'player@sentinel.test is wrong'
  own.name = 'sentinel name'
  for (const error of [foreign, parsing, own, secret, null, { message: secret, stack: secret }]) {
    assert.doesNotMatch(JSON.stringify(describeError(error)), /sentinel|secret/)
  }
  const { cause } = describeError(foreign)
  assert.deepEqual([cause.name, cause.code, cause.codeName], ['MongoServerError', 11000, 'DuplicateKey'])
})

test('causes are followed for a bounded depth, also when they form a circle', () => {
  const circle = Error('outer')
  circle.cause = new ServiceUnavailableException('generic', { cause: circle })
  let depth = 0
  for (let next = describeError(circle); next; next = next.cause) depth++
  assert.equal(depth, 5)
})

test('records are single lines with time, level, event and the category of their error', async t => {
  const records = await logged(t, () => {
    log('info', 'core.example', { detail: 'a\nb' })
    log('error', 'core.example_failed', {}, Object.assign(Error('x'), { code: 'ECONNREFUSED' }))
  })
  assert.ok(records.every(({ time }) => Number.isFinite(Date.parse(time))))
  assert.deepEqual(records.map(({ level, event, category, error }) => [level, event, category, error?.code]),
    [['info', 'core.example', undefined, undefined], ['error', 'core.example_failed', 'connection_refused', 'ECONNREFUSED']])
})

test('a repeated failure is logged once in a while with the number that was left out', async t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const write = occasionalLog(1000)
  const records = await logged(t, () => {
    for (now of [1, 2, 3, 1002]) write('same', 'warn', 'core.example')
    write('other', 'warn', 'core.other')
  })
  assert.deepEqual(records.map(({ event, repeated }) => [event, repeated]),
    [['core.example', undefined], ['core.example', 2], ['core.other', undefined]])
})

test('a fatal error is a redacted record and still ends the process', () => {
  for (const fail of ['throw Error("sentinel")', 'Promise.reject(Error("sentinel"))']) {
    const { status, stderr } = spawnSync(process.execPath, ['-e', `require('./dist/log').logCrashes(); setImmediate(() => { ${fail} })`],
      { cwd: join(__dirname, '..'), encoding: 'utf8' })
    assert.equal(status, 1)
    assert.equal(JSON.parse(stderr).event, 'core.crashed')
    assert.doesNotMatch(stderr, /sentinel/)
  }
})

test('a region that stops tells which failure stopped it', async t => {
  const limits = { catchUpSteps: 1, tickDebt: 2, queuedCommands: 1, pendingEffects: 1, snapshotEveryTicks: 100 }
  const context = tick => ({ regionId: 'region', fence: 7, tick: String(tick), epoch: {} })
  const start = (step, commit) => new RegionScheduler(0n, {}, { step, reconcile: state => state }, limits, context, () => true, commit, async () => {})
  const records = await logged(t, async () => {
    start(() => { validateHostname() }).pulse(1n)
    start(state => ({ state, effects: [] })).pulse(9n)
    const storage = start(state => ({ state, effects: [{ entities: ['ship'], payload: {} }] }), async () => { throw new MongoServerError({ code: 112, codeName: 'WriteConflict' }) })
    storage.pulse(1n)
    await storage.drain()
    start(state => ({ state, effects: [] })).stop('shutdown')
  })
  assert.deepEqual(records.map(({ event, regionId, reason, lagTicks, during, error }) => [event, regionId, reason, lagTicks, during, error?.message ?? error?.codeName]), [
    ['core.region_failed', 'region', 'domain', '1', undefined, 'Invalid Turnstile hostname'],
    ['core.region_failed', 'region', 'debt', '9', undefined, undefined],
    ['core.region_failed', 'region', 'storage', '0', 'commit', 'WriteConflict'],
  ])
})

test('a refused captcha tells a wrong secret from an outage, and never the token', async t => {
  const answers = [async () => ({ success: false, 'error-codes': ['invalid-input-secret', 'sentinel@code'] }), async () => { throw Object.assign(Error('sentinel'), { code: 'ENOTFOUND' }) }]
  const records = await logged(t, async () => {
    for (const verify of answers) assert.equal(await turnstileValidator(verify, async () => true, 'example.test')('sentinel-token', 'login'), false)
  })
  assert.deepEqual(records.map(({ event, codes, category }) => [event, codes, category]),
    [['core.captcha_refused', ['invalid-input-secret'], undefined], ['core.captcha_check_failed', undefined, 'dns_lookup_failed']])
  assert.doesNotMatch(JSON.stringify(records), /sentinel/)
})
