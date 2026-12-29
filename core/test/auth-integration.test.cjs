const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const jwt = require('jsonwebtoken')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('./local-auth-mongo.cjs')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { openAccountRepository } = require('../dist/accounts/repository')
const { authAbuse, genericAuthAccepted } = require('../dist/auth/abuse')
const { turnstileSiteverify, turnstileValidator } = require('../dist/auth/turnstile')
const { hashToken } = require('../dist/auth/tokens')
const { createOutbox } = require('../dist/mail/outbox')
const { sesProvider } = require('../dist/mail/provider')
const { ACCOUNT_PASSWORDS } = require('../dist/passwords/controller')

const keyPair = () => generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

test('local B1 fixture rejects non-loopback, credentials, shared databases and extra driver options', () => {
  const options = '/?replicaSet=rs0&directConnection=true'
  for (const value of [
    'mongodb://fixture.example.test' + options,
    'mongodb+srv://127.0.0.1' + options,
    'mongodb://127.0.0.1,fixture.example.test' + options,
    'mongodb://synthetic:placeholder@127.0.0.1' + options,
    'mongodb://127.0.0.1/shared?replicaSet=rs0&directConnection=true',
    'mongodb://127.0.0.1' + options + '&proxyHost=fixture.example.test',
    'mongodb://127.0.0.1/?replicaSet=rs0&directConnection=false',
  ]) assert.throws(() => localAuthMongoUri(value), /^Error: Invalid local auth fixture MongoDB URI$/)
  assert.equal(localAuthMongoUri('mongodb://127.0.0.1:27017' + options), 'mongodb://127.0.0.1:27017' + options)
})

test('composed B1 account flow survives key rollover and preserves authority through recovery', { timeout: 25000 }, async t => {
  const mongodbUri = localAuthMongoUri()
  const mongodbDatabase = 'salimon_b1_integration_' + randomUUID().replaceAll('-', '')
  const clock = { now: () => new Date() }
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 1000 })
  let repository
  let app
  t.after(async () => {
    try {
      await app?.close()
      if (repository) {
        await repository.close()
        await client.db(mongodbDatabase).dropDatabase()
      }
    } finally { await client.close() }
  })
  await requireLocalReplicaPrimary(client)
  repository = await openAccountRepository({ mongodbUri, mongodbDatabase }, clock)
  await repository.applyIndexes()
  await repository.applyIndexes()
  const { accounts, events, limits, tokens, outbox: jobs } = repository.models
  const origin = 'http://localhost:5173'
  const config = loadConfig({
    NODE_ENV: 'test', CLIENT_PUBLIC_URL: origin, MONGODB_URI: mongodbUri, MONGODB_DATABASE: mongodbDatabase,
  })
  const password = 'synthetic integration password'
  const newPassword = 'synthetic recovery password'
  const abuseKey = randomBytes(32)
  const csrfKey = randomBytes(32)
  const abuse = authAbuse(repository.models, abuseKey, clock)
  const verify = turnstileSiteverify('synthetic-siteverify-key', async (url, options) => {
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
    assert.equal(options.body.get('remoteip'), '127.0.0.1')
    assert.equal(options.body.get('secret'), 'synthetic-siteverify-key')
    assert.equal(options.redirect, 'error')
    return Response.json({ success: true, hostname: 'fixture.example.test',
      action: options.body.get('response') === 'wrong-action' ? 'login' : 'register',
      challenge_ts: clock.now().toISOString() })
  })
  const validateCaptcha = turnstileValidator(verify, abuse.claimCaptcha, 'fixture.example.test', clock)
  const screenPassword = async () => 'A'.repeat(35) + ':0'
  const outbox = createOutbox(repository.models, randomBytes(32), randomBytes(32), clock)
  const delivered = []
  const provider = sesProvider('synthetic-config-set', {
    async send(command, options) {
      assert.ok(options.abortSignal)
      assert.equal(command.input.FromEmailAddress, 'Salimon <noreply@salimon.net>')
      assert.equal(command.input.ConfigurationSetName, 'synthetic-config-set')
      assert.equal(command.input.EmailTags[0].Name, 'outbox_id')
      const [to] = command.input.Destination.ToAddresses
      assert.match(to, /@example\.test$/)
      const { Subject, Body } = command.input.Content.Simple
      assert.ok(Body.Html.Data)
      delivered.push({ to, subject: Subject.Data, text: Body.Text.Data })
      return { MessageId: 'synthetic-ses-' + delivered.length }
    },
  })
  const previous = keyPair()
  const next = keyPair()
  const registration = { repository, outbox, abuseKey, validateCaptcha, screenPassword, termsVersion: 'terms', privacyVersion: 'privacy' }
  const options = { outbox, screenPassword }
  let base
  async function launch(activeKeyId, key, publicKeys) {
    await app?.close()
    app = await createApp(config, registration, {
      repository, abuseKey, csrfKey, validateCaptcha, clock, keyring: {
        issuer: config.apiPublicUrl, audience: 'integration', activeKeyId, privateKey: key.privateKey, publicKeys,
      },
    }, undefined, options, { outbox }, options)
    await app.listen(0, '127.0.0.1')
    assert.equal(app.getHttpServer().address().address, '127.0.0.1')
    base = (await app.getUrl()) + '/api/v1/auth/'
  }
  async function call(route, { body, jar, source = origin, refreshId } = {}) {
    return fetch(base + route, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(4000), headers: {
      origin: source,
      ...(body && { 'content-type': 'application/json' }),
      ...(jar && { cookie: jar.cookie, 'x-csrf-token': jar.csrf }),
      ...(refreshId && { 'x-refresh-request': refreshId }),
    }, body: body && JSON.stringify(body) })
  }
  async function jar(result) {
    assert.equal(result.status, 200)
    const cookies = result.headers.getSetCookie()
    assert.equal(cookies.length, 2)
    assert.ok(cookies.every(value => /; HttpOnly; Secure; SameSite=Strict;/.test(value)))
    return {
      cookie: cookies.map(value => value.split(';')[0]).join('; '),
      access: cookies[0].split(';')[0].split('=')[1],
      csrf: (await result.json()).csrf,
    }
  }
  async function dispatch(to, subject) {
    while (await outbox.deliverNext(provider)) {}
    const message = delivered.findLast(candidate => candidate.to === to && candidate.subject === subject)
    assert.ok(message)
    const link = new URL(message.text.match(/http[^\s]+/)[0])
    assert.equal(link.search, '')
    const token = new URLSearchParams(link.hash.slice(1)).get('token')
    assert.match(token, /^[A-Za-z0-9_-]{43}$/)
    assert.ok(await tokens.exists({ tokenHash: hashToken(token) }))
    return token
  }

  const originalAddress = 'original@example.test'
  const newAddress = 'changed@example.test'
  await launch('previous', previous, new Map([['previous', previous.publicKey]]))
  const input = { username: 'IntegratedScout', email: originalAddress, password,
    captcha: 'wrong-action', termsVersion: 'terms', privacyVersion: 'privacy' }
  assert.equal((await call('register', { body: input })).status, 400)
  const created = await call('register', { body: { ...input, captcha: 'once' } })
  assert.equal(created.status, 202)
  assert.equal((await created.json()).message, genericAuthAccepted)
  assert.equal((await call('register', { body: { ...input, captcha: 'once' } })).status, 400)
  const account = await accounts.findOne({ emailKey: originalAddress }).lean()
  assert.equal(await accounts.countDocuments({ emailKey: originalAddress }), 1)
  assert.equal(account.emailVerifiedAt, undefined)
  const verification = await dispatch(originalAddress, 'Verify your Salimon email address')
  const verificationPage = await call('verify-email')
  assert.equal(verificationPage.status, 200)
  assert.match(verificationPage.headers.get('content-type'), /^text\/html/)
  assert.equal(verificationPage.headers.get('cache-control'), 'no-store')
  assert.equal(verificationPage.headers.get('referrer-policy'), 'no-referrer')
  assert.match(verificationPage.headers.get('content-security-policy'), /connect-src 'self'/)
  assert.ok(!(await verificationPage.text()).includes(verification))
  assert.equal((await fetch(base.replace('/auth/', '/health/live'))).status, 200)
  const ready = await fetch(base.replace('/auth/', '/health/ready'), { signal: AbortSignal.timeout(4000) })
  assert.equal(ready.status, 200)
  assert.deepEqual(await ready.json(), { status: 'ready', database: 'ready' })
  assert.equal((await call('verify-email', { body: { token: verification } })).status, 401)
  const first = await jar(await call('login', { body: { identifier: originalAddress, password } }))
  assert.equal((await call('verify-email', { jar: { ...first, csrf: '' }, body: { token: verification } })).status, 403)
  assert.equal((await call('verify-email', { jar: first, body: { token: verification }, source: 'https://other.example.test' })).status, 403)
  assert.equal((await call('verify-email', { jar: first, body: { token: verification } })).status, 200)
  assert.equal((await call('verify-email', { jar: first, body: { token: verification } })).status, 400)
  const bad = await call('login', { body: { identifier: originalAddress, password: 'synthetic wrong password' } })
  const absent = await call('login', { body: { identifier: 'unknown@example.test', password: 'synthetic wrong password' } })
  assert.equal(bad.status, 401)
  assert.equal(absent.status, 401)
  assert.deepEqual(await bad.json(), await absent.json())
  const loggedIn = await jar(await call('login', { body: { identifier: originalAddress, password } }))
  const authDb = accounts.db.db
  assert.equal(await authDb.collection('characters').countDocuments(), 0)
  assert.equal(await authDb.collection('ship_custody').countDocuments(), 0)
  assert.equal(jwt.decode(loggedIn.access, { complete: true }).header.kid, 'previous')
  assert.equal((await call('request-email-change', { body: { email: newAddress }, jar: loggedIn, source: 'http://outside.example' })).status, 403)
  assert.equal((await call('request-email-change', { body: { email: newAddress }, jar: { ...loggedIn, csrf: 'wrong' } })).status, 403)
  assert.equal((await call('request-email-change', { body: { email: newAddress }, jar: loggedIn })).status, 202)
  const emailToken = await dispatch(newAddress, 'Confirm your Salimon email change')
  assert.ok(await accounts.exists({ _id: account._id, emailKey: originalAddress }))

  const both = new Map([['previous', previous.publicKey], ['next', next.publicKey]])
  await launch('next', next, both)
  assert.equal((await call('me', { jar: loggedIn })).status, 200)
  const refreshId = randomUUID()
  const concurrent = await Promise.all([
    call('refresh', { body: {}, jar: loggedIn, refreshId }),
    call('refresh', { body: {}, jar: loggedIn, refreshId }),
  ])
  assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 409])
  const rolled = await jar(concurrent.find(result => result.ok))
  assert.equal(jwt.decode(rolled.access, { complete: true }).header.kid, 'next')
  assert.equal((await call('confirm-email-change', { body: { token: emailToken }, jar: rolled })).status, 204)
  assert.ok(await accounts.exists({ _id: account._id, emailKey: newAddress }))
  await launch('next', next, new Map([['next', next.publicKey]]))
  assert.equal((await call('me', { jar: loggedIn })).status, 401)
  assert.equal((await call('me', { jar: rolled })).status, 200)

  const requested = await call('forgot-password', { body: { email: newAddress } })
  assert.equal(requested.status, 202)
  await app.get(ACCOUNT_PASSWORDS).waitForResetRequests()
  const reset = await dispatch(newAddress, 'Reset your Salimon password')
  const resetResult = await call('reset-password', { body: { token: reset, password: newPassword } })
  assert.equal(resetResult.status, 204)
  assert.match(resetResult.headers.getSetCookie()[0], /Max-Age=0/)
  assert.equal((await call('me', { jar: rolled })).status, 401)
  assert.equal((await call('login', { body: { identifier: newAddress, password: newPassword } })).status, 200)

  const sent = await jobs.find({ status: 'sent' }).lean()
  assert.ok(sent.length >= 4)
  assert.ok(sent.every(job => job.payload === undefined && job.recipientKey === undefined))
  const audit = await events.find().lean()
  assert.ok(audit.some(event => event.kind === 'login_failed'))
  assert.doesNotMatch(JSON.stringify(audit), /@example\.test|synthetic wrong|127\.0\.0\.1/)
  assert.equal((await events.collection.indexes()).find(index => index.name === 'v1_audit_cleanup').expireAfterSeconds, 90 * 24 * 60 * 60)
  assert.ok((await limits.find().lean()).every(row => !row.key.includes('@') && !row.key.includes('127.0.0.1')))
})
