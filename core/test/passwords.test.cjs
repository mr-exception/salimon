const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { openAccountRepository } = require('../dist/accounts/repository')
const { accountSessions } = require('../dist/sessions/service')
const { hashNewPassword, verifyPassword } = require('../dist/auth/password')
const { createOutbox } = require('../dist/mail/outbox')
const { hashToken } = require('../dist/auth/tokens')
const { ACCOUNT_PASSWORDS } = require('../dist/passwords/controller')

test('local password API uses atomic credential, token, session and mail transitions', { timeout: 25000 }, async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_password_test_' + randomUUID().replaceAll('-', '')
  let now = new Date()
  const clock = { now: () => now }
  const advance = ms => { now = new Date(+now + ms) }
  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase }, clock)
  const client = new MongoClient(mongodbUri)
  let app
  t.after(async () => {
    try {
      await app?.close()
      await repository.close()
      await client.db(mongodbDatabase).dropDatabase()
    } finally { await client.close() }
  })
  await repository.applyIndexes()
  const original = 'synthetic original password'
  const changed = 'synthetic changed password'
  const recovered = 'synthetic recovered password'
  const screenPassword = async () => 'A'.repeat(35) + ':0'
  const seed = (username, email, passwordHash, verified = true) => repository.transaction(async session => {
    const account = await repository.insertAccount({ username, email, termsVersion: 'terms', privacyVersion: 'privacy' }, session)
    const values = { ...(passwordHash ? { passwordHash } : {}), ...(verified ? { emailVerifiedAt: now } : {}) }
    await repository.models.accounts.updateOne({ _id: account.id }, { $set: values }, { session })
    return account
  })
  const email = 'provider@example.test'
  const provider = await seed('ProviderScout', email)
  await seed('OtherScout', 'other@example.test')
  await seed('UnverifiedScout', 'unverified@example.test', await hashNewPassword(original, screenPassword), false)
  const identity = await repository.models.identities.create({ accountId: provider.id, issuer: 'https://provider.example.test',
    subject: 'synthetic-provider-subject', createdAt: now })
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const options = {
    repository, clock, abuseKey: randomBytes(32), csrfKey: randomBytes(32),
    keyring: { issuer: 'https://core.example.test', audience: 'fixture', activeKeyId: 'key',
      privateKey, publicKeys: new Map([['key', publicKey]]) },
    validateCaptcha: async () => true,
  }
  const auth = await accountSessions(options)
  const origin = 'http://localhost:5173'
  const config = loadConfig({ NODE_ENV: 'test', CLIENT_PUBLIC_URL: origin })
  const durable = createOutbox(repository.models, randomBytes(32), randomBytes(32), clock)
  let failEnqueue = false
  let holdResetMail
  const outbox = { ...durable, enqueue: async (...args) => {
    if (args[0].kind === 'reset') await holdResetMail?.()
    if (failEnqueue) throw new Error('synthetic queue failure')
    return durable.enqueue(...args)
  }}
  await assert.rejects(createApp({ ...config, mode: 'production' }, undefined, options, undefined,
    { outbox, screenPassword }), /local Core/)
  app = await createApp(config, undefined, options, undefined, { outbox, screenPassword })
  await app.listen(0, '127.0.0.1')
  const passwords = app.get(ACCOUNT_PASSWORDS)
  const endpoint = (await app.getUrl()) + '/api/v1/auth/'
  const federated = async () => {
    const result = await auth.issueFederated(provider.id, identity._id)
    return { cookie: '__Host-salimon-access=' + result.access, csrf: result.csrf }
  }
  const post = (path, body, jar, from = origin) => fetch(endpoint + path, { method: 'POST', signal: AbortSignal.timeout(4000),
    headers: { origin: from, 'content-type': 'application/json',
      ...(jar && { cookie: jar.cookie, 'x-csrf-token': jar.csrf }) }, body: JSON.stringify(body),
  })
  const login = async password => {
    const response = await post('login', { identifier: email, password })
    assert.equal(response.status, 200)
    const { csrf } = await response.json()
    return { csrf, cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') }
  }
  const me = jar => fetch(endpoint + 'me', { headers: { cookie: jar.cookie } })
  const messages = []
  const mockMail = { send: async message => { messages.push(message); return 'mock-id' } }
  const drain = async () => { while (await outbox.deliverNext(mockMail)) {} }
  const tokenFromLatest = () => new URLSearchParams(new URL(messages.findLast(message =>
    message.subject === 'Reset your Salimon password').text.match(/http[^\s]+/)[0]).hash.slice(1)).get('token')
  const forgotten = async (address, settle = true) => {
    const response = await post('forgot-password', { email: address })
    assert.equal(response.status, 202)
    const body = await response.json()
    if (settle) await passwords.waitForResetRequests()
    return body
  }
  const readHash = async () => (await repository.models.accounts.findById(provider.id).select('+passwordHash')).passwordHash

  const unknown = await forgotten('missing@example.test')
  assert.deepEqual(await forgotten('other@example.test'), unknown)
  assert.deepEqual(await forgotten('unverified@example.test'), unknown)
  assert.equal(await repository.models.tokens.countDocuments({ purpose: 'reset' }), 0)

  const stale = await federated()
  advance(10 * 60_000)
  assert.equal((await post('set-password', { password: original }, stale)).status, 400)
  const owner = await federated()
  assert.equal((await post('set-password', { password: original }, { ...owner, csrf: 'wrong' })).status, 403)
  assert.equal((await post('set-password', { password: original }, owner, 'http://other.example')).status, 403)
  assert.equal((await post('set-password', { password: 'short' }, owner)).status, 400)
  const first = await Promise.all([post('set-password', { password: original }, owner),
    post('set-password', { password: original }, owner)])
  assert.deepEqual(first.map(response => response.status).sort(), [204, 400])
  const current = await login(original)
  const other = await login(original)
  assert.equal((await post('change-password', { password: changed, oldPassword: false }, current)).status, 400)
  assert.equal((await post('change-password', { password: changed, oldPassword: 'synthetic wrong password' }, current)).status, 400)
  failEnqueue = true
  assert.equal((await post('change-password', { password: changed, oldPassword: original }, current)).status, 503)
  assert.ok(await verifyPassword(await readHash(), original))
  assert.equal((await me(other)).status, 200)
  failEnqueue = false
  const changes = await Promise.all([post('change-password', { password: changed, oldPassword: original }, current),
    post('change-password', { password: changed, oldPassword: original }, current)])
  assert.deepEqual(changes.map(response => response.status).sort(), [204, 400])
  assert.equal((await me(current)).status, 200)
  assert.equal((await me(other)).status, 401)
  assert.equal((await me(owner)).status, 401)
  const beforeReset = await login(changed)
  await drain()
  assert.equal(messages.filter(message => message.subject === 'Your Salimon password was updated').length, 2)

  failEnqueue = true
  assert.deepEqual(await forgotten(email), unknown)
  assert.equal(await repository.models.tokens.countDocuments({ purpose: 'reset' }), 0)
  failEnqueue = false
  const blocked = Promise.withResolvers()
  const release = Promise.withResolvers()
  holdResetMail = async () => {
    blocked.resolve()
    await release.promise
  }
  try {
    const eligibleResponse = forgotten(email, false)
    const deadline = setTimeout(() => blocked.reject(new Error('Reset transaction never reached enqueue')), 4000)
    try { await Promise.all([blocked.promise, eligibleResponse]) } finally { clearTimeout(deadline) }
    // Both HTTP responses finish while the eligible account's transaction
    // is still held at enqueue. The unknown request sits behind it.
    assert.deepEqual(await eligibleResponse, unknown)
    assert.deepEqual(await forgotten('missing@example.test', false), unknown)
    assert.equal(await repository.models.outbox.countDocuments({ kind: 'reset' }), 0)
  } finally {
    holdResetMail = undefined
    release.resolve()
  }
  await passwords.waitForResetRequests()
  await outbox.deliverNext({ send: async () => { throw new Error('synthetic provider unavailable') } })
  assert.equal(await repository.models.outbox.countDocuments({ kind: 'reset', outcome: 'retry' }), 1)
  advance(30_001)
  await drain()
  const expired = tokenFromLatest()
  const expiredRow = await repository.models.tokens.findOne({ tokenHash: hashToken(expired) })
  assert.equal(+expiredRow.expiresAt - +expiredRow.createdAt, 30 * 60_000)
  now = expiredRow.expiresAt
  assert.equal((await post('reset-password', { token: expired, password: recovered })).status, 400)
  assert.equal((await post('reset-password', { token: 'bad', password: recovered })).status, 400)

  assert.deepEqual(await forgotten(email), unknown)
  await drain()
  const limited = tokenFromLatest()
  assert.deepEqual(await forgotten(email), unknown)
  await drain()
  assert.equal(tokenFromLatest(), limited)
  advance(60 * 60_000)
  await forgotten(email)
  await drain()
  const sibling = tokenFromLatest()
  await forgotten(email)
  await drain()
  const token = tokenFromLatest()
  // A newer link leaves the older one alone.
  assert.notEqual(sibling, token)
  assert.equal(await repository.models.tokens.countDocuments({ accountId: provider.id, purpose: 'reset', consumedAt: null, expiresAt: { $gt: now } }), 2)
  const page = await fetch(endpoint + 'reset-password')
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  assert.match(await page.text(), /location\.hash/)
  failEnqueue = true
  assert.equal((await post('reset-password', { token, password: recovered })).status, 503)
  assert.equal((await repository.models.tokens.findOne({ tokenHash: hashToken(token) })).consumedAt, null)
  assert.equal((await me(beforeReset)).status, 200)
  failEnqueue = false
  const requests = await Promise.all([post('reset-password', { token, password: recovered }),
    post('reset-password', { token: sibling, password: recovered })])
  assert.deepEqual(requests.map(response => response.status).sort(), [204, 400])
  assert.match(requests.find(response => response.status === 204).headers.getSetCookie()[0], /Max-Age=0/)
  for (const used of [token, sibling]) assert.equal((await post('reset-password', { token: used, password: recovered })).status, 400)
  assert.equal((await me(current)).status, 401)
  assert.equal((await me(beforeReset)).status, 401)
  assert.equal(await repository.models.sessions.countDocuments({ accountId: provider.id, revokedAt: null }), 0)
  await drain()
  assert.equal(messages.filter(message => message.subject === 'Your Salimon password was updated').length, 3)
  assert.ok(await verifyPassword(await readHash(), recovered))
  await login(recovered)
})
