const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const jwt = require('jsonwebtoken')
const { MongoClient } = require('mongodb')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { openAccountRepository } = require('../dist/accounts/repository')
const { hashNewPassword } = require('../dist/auth/password')
const { createOutbox } = require('../dist/mail/outbox')
const { googleProvider } = require('../dist/oidc/provider')

test('Google adapter uses fixed endpoints and returns only the ID token', async () => {
  const provider = googleProvider('fixture-client', 'fixture-secret', async (url, options) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    assert.equal(options.redirect, 'error')
    assert.equal(options.body.get('code_verifier'), 'fixture-verifier')
    return Response.json({ id_token: 'synthetic-id', access_token: 'synthetic-access', refresh_token: 'synthetic-refresh' })
  })
  assert.equal(await provider.exchange({ code: 'fixture', verifier: 'fixture-verifier', redirectUri: 'https://fixture.example.test/callback' }), 'synthetic-id')
  assert.equal(provider.trustsEmail('user@gmail.com'), true)
  assert.equal(provider.trustsEmail('user@example.test'), false)
  assert.equal(provider.trustsEmail('user@example.test', 'example.test'), true)
})

test('local OIDC HTTP entry point with signed mock claims and isolated MongoDB', { timeout: 20000 }, async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_oidc_' + randomUUID().replaceAll('-', '')
  let now = new Date()
  const clock = { now: () => now }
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
  const password = 'synthetic password fixture'
  const { accounts, identities, oidcFlows, sessions, outbox: jobs } = repository.models
  const passwordHash = await hashNewPassword(password, async () => 'A'.repeat(35) + ':0')
  const existing = await repository.transaction(async session => {
    const account = await repository.insertAccount({
      username: 'LocalScout', email: 'local@example.test', termsVersion: 't1', privacyVersion: 'p1',
    }, session)
    await accounts.updateOne({ _id: account.id }, { $set: { passwordHash } }, { session })
    return account
  })
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const origin = 'http://localhost:5173'
  const config = loadConfig({ NODE_ENV: 'test', CLIENT_PUBLIC_URL: origin, API_PUBLIC_URL: 'http://127.0.0.1:35059' })
  const callbackUrl = config.apiPublicUrl + '/api/v1/auth/google/callback'
  const codes = new Map()
  const provider = {
    issuer: 'https://mock-oidc.example.test', clientId: 'fixture-client',
    authorizationEndpoint: 'https://mock-oidc.example.test/authorize',
    trustsEmail: address => address.endsWith('@verified.example.test'),
    signingKey: async kid => {
      assert.equal(kid, 'fixture')
      return createPublicKey(publicKey)
    },
    exchange: async ({ code, verifier, redirectUri }) => {
      const fixture = codes.get(code)
      assert.ok(fixture)
      assert.equal(redirectUri, callbackUrl)
      assert.equal(createHash('sha256').update(verifier).digest('base64url'), fixture.challenge)
      codes.delete(code)
      return fixture.token
    },
  }
  const sessionOptions = {
    repository, clock, abuseKey: randomBytes(32), csrfKey: randomBytes(32),
    keyring: { issuer: config.apiPublicUrl, audience: 'local', activeKeyId: 'fixture',
      privateKey, publicKeys: new Map([['fixture', publicKey]]) },
    validateCaptcha: async (token, action) => token === 'fixture-captcha' && action === 'oidc',
  }
  const oidcOptions = {
    provider, repository, clock, callbackUrl, flowKey: randomBytes(32),
    outbox: createOutbox(repository.models, randomBytes(32), randomBytes(32), clock),
    termsVersion: 't1', privacyVersion: 'p1',
  }
  await assert.rejects(createApp({ ...config, mode: 'production' }, undefined, sessionOptions, oidcOptions), /local Core/)
  app = await createApp(config, undefined, sessionOptions, oidcOptions)
  await app.listen(0, '127.0.0.1')
  const base = (await app.getUrl()) + '/api/v1/auth/'
  const cookies = response => response.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  function call(path, { method = 'GET', body, jar = '', csrf, from = origin } = {}) {
    return fetch(base + path, { method, headers: {
      origin: from, cookie: jar, ...(body ? { 'content-type': 'application/json' } : {}),
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
    }, body: body && JSON.stringify(body) })
  }
  const local = await call('login', { method: 'POST', body: { identifier: 'LocalScout', password } })
  assert.equal(local.status, 200)
  const localJar = cookies(local)
  const { csrf } = await local.json()
  const linked = { jar: localJar, csrf }
  async function start(context) {
    const response = await call(context ? 'google/link' : 'google', {
      method: 'POST', body: { captcha: 'fixture-captcha', redirectUri: 'https://arbitrary.example.test' }, ...context,
    })
    assert.equal(response.status, 200)
    const url = new URL((await response.json()).authorizationUrl)
    assert.equal(url.origin, 'https://mock-oidc.example.test')
    assert.equal(url.searchParams.get('redirect_uri'), callbackUrl)
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(url.searchParams.get('scope'), 'openid email profile')
    return { params: url.searchParams, browser: cookies(response) }
  }
  function prepare(flow, subject, email, extra = {}) {
    const code = randomUUID()
    const issued = Math.floor(+now / 1000)
    const token = jwt.sign({
      iss: provider.issuer, aud: provider.clientId, sub: subject, email,
      email_verified: true, iat: issued, exp: issued + 60, nonce: flow.params.get('nonce'), ...extra,
    }, privateKey, { algorithm: 'RS256', keyid: 'fixture' })
    codes.set(code, { challenge: flow.params.get('code_challenge'), token })
    return code
  }
  function finish(flow, code, jar = flow.browser, state = flow.params.get('state')) {
    return call('google/callback?' + new URLSearchParams({ state, code }), { jar })
  }
  const register = (flow, response, username, fields = {}) => call('complete-registration', {
    method: 'POST', jar: flow.browser + '; ' + cookies(response),
    body: { username, termsVersion: 't1', privacyVersion: 'p1', ...fields },
  })

  assert.equal((await call('google', { method: 'POST', from: 'https://outside.example.test' })).status, 403)
  for (const bad of [{ nonce: 'wrong' }, { aud: 'wrong' }, { iss: 'https://wrong.example.test' },
    { exp: Math.floor(+now / 1000) }, { sub: '' }]) {
    const flow = await start()
    assert.equal((await finish(flow, prepare(flow, 'bad-subject', 'user@verified.example.test', bad))).status, 400)
  }
  const collision = await start()
  const collisionCode = prepare(collision, 'same-email-only', 'local@example.test')
  assert.equal((await finish(collision, collisionCode, '', collision.params.get('state'))).status, 400)
  assert.equal((await finish(collision, collisionCode, collision.browser, 'A'.repeat(43))).status, 400)
  const collisionCallback = await finish(collision, collisionCode)
  assert.deepEqual(await collisionCallback.json(), { outcome: 'registration' })
  assert.equal((await register(collision, collisionCallback, 'CollisionScout')).status, 400)
  assert.equal(await identities.countDocuments(), 0)
  assert.equal(await accounts.countDocuments(), 1)

  const fresh = await start()
  const code = prepare(fresh, 'federated-subject', 'new@verified.example.test')
  const callbacks = await Promise.all([finish(fresh, code), finish(fresh, code)])
  assert.deepEqual(callbacks.map(response => response.status).sort(), [200, 400])
  const completed = callbacks.find(response => response.ok)
  assert.equal((await register(fresh, completed, 'FederatedScout', { termsVersion: 'old' })).status, 400)
  assert.equal((await register(fresh, completed, 'FederatedScout')).status, 201)
  assert.equal((await register(fresh, completed, 'OtherScout')).status, 400)
  const federated = await accounts.findOne({ usernameKey: 'federatedscout' })
  assert.ok(federated.emailVerifiedAt)
  const returnFlow = await start()
  const returned = await finish(returnFlow, prepare(returnFlow, 'federated-subject', 'different@example.test'))
  assert.deepEqual(await returned.json(), { outcome: 'signed-in' })
  const googleJar = cookies(returned)
  const googleMe = await (await call('me', { jar: googleJar })).json()
  assert.equal(googleMe.accountId, federated.id)
  assert.equal((await accounts.findById(federated.id)).emailKey, 'new@verified.example.test')
  assert.equal((await call('google/link', { method: 'DELETE', jar: googleJar, csrf: googleMe.csrf })).status, 400)

  const duplicate = await start(linked)
  const duplicateCallback = await finish(duplicate, prepare(duplicate, 'federated-subject', 'new@verified.example.test'))
  assert.equal((await call('google/link/complete', {
    method: 'POST', jar: [localJar, duplicate.browser, cookies(duplicateCallback)].join('; '), csrf,
  })).status, 400)
  assert.equal(await identities.countDocuments({ accountId: existing.id }), 0)

  const linkFlow = await start(linked)
  const linkResult = await finish(linkFlow, prepare(linkFlow, 'explicit-subject', 'other@verified.example.test'))
  assert.deepEqual(await linkResult.json(), { outcome: 'link' })
  const linkJar = [localJar, linkFlow.browser, cookies(linkResult)].join('; ')
  assert.equal((await call('google/link/complete', { method: 'POST', jar: linkJar, csrf: 'wrong' })).status, 403)
  const otherSession = await call('login', { method: 'POST', body: { identifier: 'LocalScout', password } })
  assert.equal(otherSession.status, 200)
  const otherJar = [cookies(otherSession), linkFlow.browser, cookies(linkResult)].join('; ')
  const otherCsrf = (await otherSession.json()).csrf
  assert.equal((await call('google/link/complete', { method: 'POST', jar: otherJar, csrf: otherCsrf })).status, 400)
  assert.equal((await call('google/link/complete', { method: 'POST', jar: linkJar, csrf })).status, 204)
  assert.equal((await accounts.findById(existing.id)).emailKey, 'local@example.test')
  const linkedLogin = await start()
  const linkedSession = await finish(linkedLogin, prepare(linkedLogin, 'explicit-subject', 'different@example.test'))
  const linkedJar = cookies(linkedSession)
  assert.equal((await (await call('me', { jar: linkedJar })).json()).accountId, existing.id)

  const unverified = await start()
  const unverifiedCallback = await finish(unverified, prepare(unverified, 'another-subject', 'unverified@example.test'))
  assert.equal((await register(unverified, unverifiedCallback, 'VerifyScout')).status, 201)
  assert.equal((await accounts.findOne({ usernameKey: 'verifyscout' })).emailVerifiedAt, undefined)
  assert.equal(await jobs.countDocuments(), 1)
  now = new Date(+now + 10 * 60_000)
  assert.equal((await call('google/link', { method: 'DELETE', ...linked })).status, 400)
  const reauth = await call('login', { method: 'POST', body: { identifier: 'LocalScout', password } })
  const reauthJar = cookies(reauth)
  const reauthCsrf = (await reauth.json()).csrf
  assert.equal((await call('google/link', { method: 'DELETE', jar: reauthJar, csrf: reauthCsrf })).status, 204)
  assert.equal((await call('me', { jar: linkedJar })).status, 401)
  assert.equal(await identities.countDocuments({ accountId: existing.id }), 0)
  assert.equal((await call('me', { jar: reauthJar })).status, 200)

  assert.ok(!(await oidcFlows.find().lean()).some(row => Object.keys(row).some(key => /token|verifier/i.test(key))))
  assert.ok(await sessions.exists({ accountId: federated.id }))
})
