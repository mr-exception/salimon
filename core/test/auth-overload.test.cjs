const assert = require('node:assert/strict')
const { once } = require('node:events')
const { connect } = require('node:net')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { createRuntimeApp } = require('../dist/app')
const { loadAuthRuntimeConfig } = require('../dist/auth/runtime-config')
const { hashNewPassword } = require('../dist/auth/password')
const { database, origin, until } = require('./online/fixture.cjs')

const password = 'synthetic password fixture'

async function runtime(t, limits) {
  const env = await database(t)
  const passwordHash = await hashNewPassword(password, async () => 'A'.repeat(35) + ':0')
  const { id } = await env.account('Pilot')
  await env.db.collection('accounts').updateOne({ _id: id }, { $set: { passwordHash, emailVerifiedAt: new Date() } })
  const app = await createRuntimeApp(env.config, { ...env.env, ...limits })
  env.cleanups.push(() => app.close())
  await app.listen(0, '127.0.0.1')
  const base = (await app.getUrl()).replace('[::1]', '127.0.0.1')
  const headers = address => ({ 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.99, ' + address, Origin: origin })
  const call = (path, address, body) => fetch(base + '/api/v1/' + path, { method: body ? 'POST' : 'GET',
    headers: { ...headers(address), ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) })
  const login = (address, identifier = 'Pilot') => call('auth/login', address, { identifier, password })
  return { env, base, call, login }
}

test('every limit has a default and refuses a value that cannot work', async t => {
  const { env, config } = await database(t)
  const load = overrides => loadAuthRuntimeConfig({ ...env, ...overrides }, config).load
  assert.deepEqual(load({ AUTH_CONCURRENT_REQUESTS: '' }), { requestsPerClientPerMinute: 120, concurrentRequests: 24,
    concurrentRequestsPerClient: 4, passwordOperations: 2, queuedPasswordOperations: 8, passwordQueueMs: 3000, providerRequests: 4 })
  assert.equal(load({ AUTH_PROVIDER_REQUESTS: '9' }).providerRequests, 9)
  for (const [variable, value] of [['AUTH_PASSWORD_OPERATIONS', '0'], ['AUTH_PASSWORD_OPERATIONS', '65'], ['AUTH_CONCURRENT_REQUESTS', '1.5'],
    ['AUTH_PASSWORD_QUEUE_MS', 'soon'], ['AUTH_CONCURRENT_REQUESTS_PER_CLIENT', '25']]) assert.throws(() => load({ [variable]: value }), { variable })
})

test('a refused request reaches neither its body nor the database, whatever address it claims', { timeout: 30_000 }, async t => {
  const { env, base, call, login } = await runtime(t, { AUTH_REQUESTS_PER_CLIENT_PER_MINUTE: '6' })
  for (let count = 0; count < 6; count++) assert.equal((await call('auth/google/pending', '192.0.2.1')).status, 200)
  const counters = () => env.db.collection('rate_limits').countDocuments()
  const before = await counters()
  const refused = await login('192.0.2.1')
  assert.equal(refused.status, 429)
  assert.ok(Number(refused.headers.get('retry-after')) > 30)
  assert.equal(refused.headers.get('access-control-allow-origin'), origin)
  assert.match(refused.headers.get('access-control-expose-headers'), /Retry-After/)
  assert.deepEqual(await refused.json(), { statusCode: 429, message: 'Unable to complete the request.' })
  assert.equal(await counters(), before)
  // Others go on, and so does everything that is not sign-in.
  assert.equal((await login('192.0.2.2')).status, 200)
  for (let count = 0; count < 10; count++) assert.equal((await fetch(base + '/api/v1/health/live')).status, 200)
})

test('requests in progress are bounded until their work ends, also when the client is gone', { timeout: 30_000 }, async t => {
  // Turnstile does not answer until the test says so.
  const answers = []
  const original = globalThis.fetch
  const stalled = (url, ...rest) => String(url).startsWith('https://challenges.') ?
    new Promise(resolve => answers.push(() => resolve(Response.json({ success: false })))) : original(url, ...rest)
  globalThis.fetch = stalled
  t.after(() => { globalThis.fetch = original })
  const { base, call, login } = await runtime(t, { AUTH_CONCURRENT_REQUESTS: '3', AUTH_CONCURRENT_REQUESTS_PER_CLIENT: '2' })
  const register = (address, signal) => fetch(base + '/api/v1/auth/register', { method: 'POST', signal,
    headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': address, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'Someone', email: 'someone@example.test', password, captcha: 'x', termsVersion: 'terms', privacyVersion: 'privacy' }) })
  const leaving = new AbortController()
  const gone = [register('192.0.2.1', leaving.signal), register('192.0.2.1', leaving.signal)]
  await until(() => answers.length === 2)
  assert.equal((await call('auth/google/pending', '192.0.2.1')).status, 429)
  leaving.abort()
  await Promise.allSettled(gone)
  await delay(50)
  assert.equal((await call('auth/google/pending', '192.0.2.1')).status, 429)
  const third = register('192.0.2.2')
  await until(() => answers.length === 3)
  const full = await login('192.0.2.3')
  assert.equal(full.status, 503)
  assert.equal(full.headers.get('retry-after'), '1')
  assert.equal((await fetch(base + '/api/v1/health/ready')).status, 200)
  for (const answer of answers) answer()
  assert.equal((await third).status, 400)
  await until(async () => (await call('auth/google/pending', '192.0.2.1')).status === 200)
  assert.equal((await login('192.0.2.3')).status, 200)
})

test('a flood of sign-ins gets quick refusals, and a player signs in right after it', { timeout: 60_000 }, async t => {
  const { login } = await runtime(t, { AUTH_CONCURRENT_REQUESTS: '64', AUTH_PASSWORD_OPERATIONS: '1', AUTH_QUEUED_PASSWORD_OPERATIONS: '2' })
  const memory = process.memoryUsage().rss
  const flood = await Promise.all(Array.from({ length: 48 }, (_, index) => login(`198.51.100.${index}`, 'nobody_' + index)))
  const statuses = flood.map(response => response.status)
  assert.ok(statuses.includes(401) && statuses.includes(503), statuses.join())
  assert.ok(statuses.every(status => status === 401 || status === 503))
  assert.ok(flood.filter(({ status }) => status === 503).every(({ headers }) => headers.get('retry-after') === '3'))
  assert.ok(process.memoryUsage().rss - memory < 200 * 2 ** 20)
  assert.equal((await login('192.0.2.7')).status, 200)
})

test('a client that never finishes its request loses its place', { timeout: 30_000 }, async t => {
  const { base, call } = await runtime(t, { AUTH_CONCURRENT_REQUESTS: '1', AUTH_CONCURRENT_REQUESTS_PER_CLIENT: '1' })
  const slow = connect(Number(new URL(base).port), '127.0.0.1')
  slow.on('error', () => {})
  slow.write('POST /api/v1/auth/login HTTP/1.1\r\nHost: core\r\nX-Forwarded-Proto: https\r\nX-Forwarded-For: 192.0.2.1\r\n' +
    'Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{')
  await until(async () => (await call('auth/google/pending', '192.0.2.2')).status === 503)
  await once(slow, 'close')
  await until(async () => (await call('auth/google/pending', '192.0.2.2')).status === 200)
})
