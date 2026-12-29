const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const jwt = require('jsonwebtoken')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('./local-auth-mongo.cjs')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { openAccountRepository } = require('../dist/accounts/repository')
const { hashNewPassword } = require('../dist/auth/password')
const { createOutbox } = require('../dist/mail/outbox')
const { googleProvider } = require('../dist/oidc/provider')
const { ACCOUNT_LIFECYCLE } = require('../dist/account-lifecycle/controller')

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
  const mongodbUri = localAuthMongoUri()
  const mongodbDatabase = 'salimon_oidc_' + randomUUID().replaceAll('-', '')
  let now = new Date()
  const clock = { now: () => now }
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 1000 })
  let repository
  let app
  const otherApps = []
  t.after(async () => {
    try {
      await app?.close()
      await Promise.all(otherApps.map(instance => instance.close()))
      if (repository) {
        await repository.close()
        await client.db(mongodbDatabase).dropDatabase()
      }
    } finally { await client.close() }
  })
  await requireLocalReplicaPrimary(client)
  repository = await openAccountRepository({ mongodbUri, mongodbDatabase }, clock)
  await repository.applyIndexes()
  const password = 'synthetic password fixture'
  const { accounts, identities, oidcFlows, sessions, outbox: jobs } = repository.models
  const passwordHash = await hashNewPassword(password, async () => 'A'.repeat(35) + ':0')
  const existing = await repository.transaction(async session => {
    const account = await repository.insertAccount({
      username: 'LocalScout', email: 'local@example.test', termsVersion: 't1', privacyVersion: 'p1',
    }, session)
    await accounts.updateOne({ _id: account.id }, { $set: { passwordHash, emailVerifiedAt: now } }, { session })
    return account
  })
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const origin = 'http://localhost:5173'
  const config = loadConfig({
    NODE_ENV: 'test', CLIENT_PUBLIC_URL: origin, API_PUBLIC_URL: 'http://127.0.0.1:35059',
    MONGODB_URI: mongodbUri, MONGODB_DATABASE: mongodbDatabase,
  })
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
      assert.equal(redirectUri, fixture.redirectUri)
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
  const durable = createOutbox(repository.models, randomBytes(32), randomBytes(32), clock)
  let failKind
  const oidcOptions = {
    provider, repository, clock, callbackUrl, flowKey: randomBytes(32),
    outbox: { ...durable, enqueue: async (mail, session) => {
      if (mail.kind === failKind) throw new Error('synthetic notice queue failure')
      return durable.enqueue(mail, session)
    }},
    termsVersion: 't1', privacyVersion: 'p1',
  }
  await assert.rejects(createApp({ ...config, mode: 'production' }, undefined, sessionOptions, oidcOptions), /local Core/)
  app = await createApp(config, undefined, sessionOptions, oidcOptions, undefined, undefined, {
    outbox: oidcOptions.outbox, screenPassword: async () => 'A'.repeat(35) + ':0',
  })
  await app.listen(0, '127.0.0.1')
  const base = (await app.getUrl()) + '/api/v1/auth/'
  const ready = await fetch(base.replace('/auth/', '/health/ready'), { signal: AbortSignal.timeout(4000) })
  assert.equal(ready.status, 200)
  assert.deepEqual(await ready.json(), { status: 'ready', database: 'ready' })
  const cookies = response => response.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  function call(path, { method = 'GET', body, jar = '', csrf, from = origin, target = base } = {}) {
    return fetch(target + path, { method, headers: {
      origin: from, cookie: jar, ...(body ? { 'content-type': 'application/json' } : {}),
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
    }, body: body && JSON.stringify(body) })
  }
  const local = await call('login', { method: 'POST', body: { identifier: 'LocalScout', password } })
  assert.equal(local.status, 200)
  const localJar = cookies(local)
  const { csrf } = await local.json()
  const linked = { jar: localJar, csrf }
  async function start(context, { target = base, browser = '', redirect = callbackUrl } = {}) {
    const response = await call(context ? 'google/link' : 'google', {
      method: 'POST', target, body: { captcha: 'fixture-captcha', redirectUri: 'https://arbitrary.example.test' },
      ...context, jar: [context?.jar, browser].filter(Boolean).join('; '),
    })
    assert.equal(response.status, 200)
    const url = new URL((await response.json()).authorizationUrl)
    assert.equal(url.origin, 'https://mock-oidc.example.test')
    assert.equal(url.searchParams.get('redirect_uri'), redirect)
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
    codes.set(code, {
      challenge: flow.params.get('code_challenge'), redirectUri: flow.params.get('redirect_uri'), token,
    })
    return code
  }
  function finish(flow, code, jar = flow.browser, state = flow.params.get('state'), target = base) {
    return call('google/callback?' + new URLSearchParams({ state, code }), { jar, target })
  }
  const register = (flow, response, username, fields = {}, target = base) => call('complete-registration', {
    method: 'POST', target, jar: flow.browser + '; ' + cookies(response),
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
  const created = await register(fresh, completed, 'FederatedScout')
  assert.equal(created.status, 201)
  assert.deepEqual(await created.json(), { outcome: 'registered' })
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
  // A stored identity for an issuer without an enabled adapter is inert.
  await identities.create({
    accountId: federated.id, issuer: 'https://inert.example.test', subject: 'inert-subject', createdAt: now,
  })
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
  // An account whose address is not verified gets no second way in, neither at the start nor at the end.
  await accounts.updateOne({ _id: existing.id }, { $unset: { emailVerifiedAt: 1 } })
  assert.equal((await call('google/link/complete', { method: 'POST', jar: linkJar, csrf })).status, 400)
  assert.equal((await call('google/link', { method: 'POST', body: {}, ...linked })).status, 400)
  assert.equal(await identities.countDocuments({ accountId: existing.id }), 0)
  await accounts.updateOne({ _id: existing.id }, { $set: { emailVerifiedAt: now } })
  failKind = 'provider-linked'
  assert.equal((await call('google/link/complete', { method: 'POST', jar: linkJar, csrf })).status, 400)
  assert.equal(await identities.countDocuments({ accountId: existing.id }), 0)
  assert.equal(await repository.models.events.countDocuments({ kind: 'provider-linked', accountId: existing.id }), 0)
  failKind = undefined
  assert.equal((await call('google/link/complete', { method: 'POST', jar: linkJar, csrf })).status, 204)
  assert.equal((await call('google/link/complete', { method: 'POST', jar: linkJar, csrf })).status, 400)
  assert.equal(await jobs.countDocuments({ kind: 'provider-linked', accountId: existing.id }), 1)

  assert.equal((await accounts.findById(existing.id)).emailKey, 'local@example.test')
  const linkedLogin = await start()
  const linkedSession = await finish(linkedLogin, prepare(linkedLogin, 'explicit-subject', 'different@example.test'))
  const linkedJar = cookies(linkedSession)
  assert.equal((await (await call('me', { jar: linkedJar })).json()).accountId, existing.id)

  const unverified = await start()
  const unverifiedCallback = await finish(unverified, prepare(unverified, 'another-subject', 'unverified@example.test'))
  assert.equal((await register(unverified, unverifiedCallback, 'VerifyScout')).status, 201)
  assert.equal((await accounts.findOne({ usernameKey: 'verifyscout' })).emailVerifiedAt, undefined)
  assert.equal(await jobs.countDocuments({ kind: 'verification' }), 1)
  // Google's identity is free again when that account ends, also before a sweep. The address of the account may be another one.
  const scout = await accounts.findOne({ usernameKey: 'verifyscout' }).lean()
  await accounts.updateOne({ _id: scout._id }, { $set: { verificationDeadline: now } }, { overwriteImmutable: true })
  const anew = await start()
  const anewCallback = await finish(anew, prepare(anew, 'another-subject', 'unverified@example.test'))
  assert.equal(anewCallback.status, 200)
  assert.equal(await accounts.exists({ _id: scout._id }), null)
  assert.equal((await register(anew, anewCallback, 'VerifyScout')).status, 201)
  assert.notEqual((await accounts.findOne({ usernameKey: 'verifyscout' }).lean())._id, scout._id)
  now = new Date(+now + 10 * 60_000)
  assert.equal((await call('google/link', { method: 'DELETE', ...linked })).status, 400)
  const reauth = await call('login', { method: 'POST', body: { identifier: 'LocalScout', password } })
  const reauthJar = cookies(reauth)
  const reauthCsrf = (await reauth.json()).csrf
  failKind = 'provider-unlinked'
  assert.equal((await call('google/link', { method: 'DELETE', jar: reauthJar, csrf: reauthCsrf })).status, 400)
  assert.equal(await identities.countDocuments({ accountId: existing.id }), 1)
  assert.equal((await call('me', { jar: linkedJar })).status, 200)
  assert.equal(await repository.models.events.countDocuments({ kind: 'provider-unlinked', accountId: existing.id }), 0)
  failKind = undefined
  assert.equal((await call('google/link', { method: 'DELETE', jar: reauthJar, csrf: reauthCsrf })).status, 204)
  assert.equal((await call('google/link', { method: 'DELETE', jar: reauthJar, csrf: reauthCsrf })).status, 400)
  const notices = []
  const mock = { send: async mail => { notices.push(mail); return 'mock-' + notices.length } }
  while (await durable.deliverNext(mock)) {}
  const forExisting = notices.filter(mail => mail.to === 'local@example.test')
  assert.equal(forExisting.filter(mail => mail.subject.includes('was linked')).length, 1)
  assert.equal(forExisting.filter(mail => mail.subject.includes('was removed')).length, 1)
  assert.equal(forExisting.filter(mail => mail.subject.includes('extra security check')).length, 1)
  for (const mail of forExisting) assert.doesNotMatch(mail.text + mail.html, /https?:|href|explicit-subject|different@example/i)

  assert.equal((await call('me', { jar: linkedJar })).status, 401)
  assert.equal(await identities.countDocuments({ accountId: existing.id }), 0)
  assert.equal((await call('me', { jar: reauthJar })).status, 200)


  now = new Date(+now + 60 * 60_000)
  const alternateOrigin = 'http://127.0.0.1:35060'
  const variants = [
    { issuer: 'https://second-issuer.example.test' },
    { clientId: 'second-client' },
    { callbackOrigin: alternateOrigin },
  ]
  const isolated = await Promise.all(variants.map(async ({ callbackOrigin, ...providerOptions }) => {
    const otherConfig = callbackOrigin ? { ...config, apiPublicUrl: callbackOrigin } : config
    const redirect = otherConfig.apiPublicUrl + '/api/v1/auth/google/callback'
    const alternateProvider = { ...provider, ...providerOptions }
    const other = await createApp(otherConfig, undefined, sessionOptions, {
      ...oidcOptions, callbackUrl: redirect, provider: alternateProvider,
    })
    otherApps.push(other)
    await other.listen(0, '127.0.0.1')
    return { target: (await other.getUrl()) + '/api/v1/auth/', redirect, provider: alternateProvider }
  }))

  const original = await start()
  const originalCode = prepare(original, 'bound-registration', 'bound@verified.example.test')
  const others = await Promise.all(isolated.map(async (instance, index) => {
    const flow = await start(undefined, { ...instance, browser: original.browser })
    assert.equal(flow.browser, original.browser)
    const code = prepare(flow, 'variant-' + index, `variant${index}@verified.example.test`, {
      iss: instance.provider.issuer, aud: instance.provider.clientId,
    })
    return { ...instance, flow, code }
  }))
  for (const other of others) {
    assert.equal((await finish(original, originalCode, original.browser, original.params.get('state'), other.target)).status, 400)
    assert.equal((await finish(other.flow, other.code)).status, 400)
    assert.ok(codes.has(other.code))
  }
  const originalTicket = await finish(original, originalCode)
  assert.equal(originalTicket.status, 200)
  const otherTickets = await Promise.all(others.map(async other => {
    const response = await finish(other.flow, other.code, other.flow.browser, other.flow.params.get('state'), other.target)
    assert.equal(response.status, 200)
    return response
  }))
  for (const other of others) {
    assert.equal((await register(original, originalTicket, 'WrongProviderScout', {}, other.target)).status, 400)
  }
  assert.equal((await register(original, originalTicket, 'BoundScout')).status, 201)
  assert.equal((await register(others[0].flow, otherTickets[0], 'VariantScout', {}, others[0].target)).status, 201)
  assert.ok(await identities.exists({ issuer: provider.issuer, subject: 'bound-registration' }))
  assert.ok(await identities.exists({ issuer: others[0].provider.issuer, subject: 'variant-0' }))

  const proof = await call('login', { method: 'POST', body: { identifier: 'LocalScout', password } })
  const proofJar = cookies(proof)
  const proofCsrf = (await proof.json()).csrf
  const boundLink = await start({ jar: proofJar, csrf: proofCsrf })
  const boundLinkCallback = await finish(boundLink, prepare(boundLink, 'bound-link', 'link@verified.example.test'))
  assert.equal(boundLinkCallback.status, 200)
  const linkRequest = { method: 'POST', csrf: proofCsrf, jar: [proofJar, boundLink.browser, cookies(boundLinkCallback)].join('; ') }
  for (const other of others) {
    assert.equal((await call('google/link/complete', { ...linkRequest, target: other.target })).status, 400)
  }
  assert.equal((await call('google/link/complete', linkRequest)).status, 204)
  assert.ok(await identities.exists({ accountId: existing.id, issuer: provider.issuer, subject: 'bound-link' }))
  const staleNotice = await jobs.findOne({ accountId: existing.id, kind: 'provider-linked', status: 'pending' })
  assert.ok(staleNotice)
  await accounts.updateOne({ _id: existing.id }, { $set: { emailKey: 'changed-local@example.test' } })
  while (await durable.deliverNext(mock)) {}
  const staleResult = await jobs.findById(staleNotice._id)
  assert.equal(staleResult.outcome, 'stale')
  assert.equal(staleResult.payload, undefined)
  assert.equal(notices.filter(mail => mail.to === 'local@example.test' && mail.subject.includes('was linked')).length, 1)


  // Rows from before the provider-binding field must remain inert until TTL.
  const legacy = await start()
  const legacyState = legacy.params.get('state')
  const legacyCode = prepare(legacy, 'legacy-subject', 'legacy@verified.example.test')
  const legacyHash = createHash('sha256').update(legacyState).digest('hex')
  await oidcFlows.collection.updateOne({ secretHash: legacyHash }, { $unset: { providerBinding: 1 } })
  assert.equal((await finish(legacy, legacyCode)).status, 400)
  assert.ok(codes.has(legacyCode))

  assert.ok(!(await oidcFlows.find().lean()).some(row => Object.keys(row).some(key => /token|verifier/i.test(key))))
  assert.ok(await sessions.exists({ accountId: federated.id }))

  now = new Date(+now + 60 * 60_000)
  const deletionLogin = await start()
  const signedIn = await finish(deletionLogin, prepare(deletionLogin, 'federated-subject', 'changed@example.test'))
  assert.equal(signedIn.status, 200)
  const deletionJar = cookies(signedIn)
  const deletionContext = await (await call('me', { jar: deletionJar })).json()
  const deleted = await call('delete-account', {
    method: 'POST', body: { confirm: true }, jar: deletionJar, csrf: deletionContext.csrf,
  })
  assert.equal(deleted.status, 200)
  const matching = await start()
  const denied = await finish(matching, prepare(matching, 'federated-subject', 'different@example.test'))
  assert.equal(denied.status, 400)
  assert.deepEqual(denied.headers.getSetCookie(), [])
  await app.get(ACCOUNT_LIFECYCLE).waitForRecovery()
  assert.ok(await repository.models.outbox.exists({ accountId: federated.id, kind: 'reactivation' }))
  assert.ok(await identities.exists({ issuer: provider.issuer, subject: 'federated-subject', accountId: federated.id }))
  assert.equal(await sessions.countDocuments({ accountId: federated.id, revokedAt: null }), 0)

  const sameEmail = await start()
  const newSubject = await finish(sameEmail, prepare(sameEmail, 'reserved-email-subject', 'new@verified.example.test'))
  assert.equal((await register(sameEmail, newSubject, 'BlockedGoogleScout')).status, 400)
  await app.get(ACCOUNT_LIFECYCLE).waitForRecovery()
  assert.equal(await accounts.countDocuments({ emailKey: 'new@verified.example.test' }), 1)
  assert.equal(await identities.countDocuments({ subject: 'reserved-email-subject' }), 0)
  await repository.models.limits.deleteMany({})
  // Google vouches for this address, but an unverified account holds it. The new player gets a mail, not that account.
  await accounts.updateOne({ usernameKey: 'verifyscout' }, { $set: { emailKey: 'held@verified.example.test' } })
  const held = await start()
  const heldCallback = await finish(held, prepare(held, 'held-subject', 'held@verified.example.test'))
  assert.equal((await register(held, heldCallback, 'HeldScout')).status, 400)
  assert.equal(await jobs.countDocuments({ kind: 'email-reclaim' }), 1)
  assert.equal(await identities.countDocuments({ subject: 'held-subject' }), 0)
})
