const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { openAccountRepository } = require('../dist/accounts/repository')
const { hashNewPassword } = require('../dist/auth/password')
const { hashToken, randomToken, actionTokens } = require('../dist/auth/tokens')
const { createOutbox } = require('../dist/mail/outbox')
const { PermanentMailFailure } = require('../dist/mail/provider')

test('local verified email changes preserve authority, expiry and atomic uniqueness', { timeout: 25000 }, async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_email_test_' + randomUUID().replaceAll('-', '')
  let now = new Date()
  const clock = { now: () => now }
  const hour = 60 * 60_000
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
  const { accounts, sessions, tokens } = repository.models
  const password = 'synthetic email test password'
  const passwordHash = await hashNewPassword(password, async () => 'A'.repeat(35) + ':0')
  const seed = (username, email, verified = false) => repository.transaction(async session => {
    const account = await repository.insertAccount({ username, email, termsVersion: 'terms', privacyVersion: 'privacy' }, session)
    await accounts.updateOne({ _id: account.id }, {
      $set: { passwordHash, ...(verified && { emailVerifiedAt: now }), nextVerificationReminderAt: new Date(+now + hour) },
    }, { session })
    return account
  })
  const first = await seed('FirstScout', 'first@example.test')
  const second = await seed('SecondScout', 'second@example.test', true)
  const third = await seed('ThirdScout', 'third@example.test', true)
  const fourth = await seed('FourthScout', 'fourth@example.test')
  const legacy = randomToken()
  await tokens.create({ tokenHash: hashToken(legacy), accountId: first.id, addressKey: 'legacy@example.test',
    purpose: 'email-change', createdAt: now, expiresAt: new Date(+now + hour) })
  await repository.applyIndexes()
  assert.ok(await tokens.exists({ tokenHash: hashToken(legacy) }))

  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const origin = 'http://localhost:5173'
  const config = loadConfig({ NODE_ENV: 'test', CLIENT_PUBLIC_URL: origin })
  const auth = {
    repository, clock, abuseKey: randomBytes(32), csrfKey: randomBytes(32),
    keyring: { issuer: 'https://core.example.test', audience: 'fixture', activeKeyId: 'key',
      privateKey, publicKeys: new Map([['key', publicKey]]) },
    validateCaptcha: async () => true,
  }
  const durable = createOutbox(repository.models, randomBytes(32), randomBytes(32), clock)
  let failKind
  const outbox = { ...durable, enqueue: async (mail, session) => {
    if (mail.kind === failKind) throw new Error('synthetic queue failure')
    return durable.enqueue(mail, session)
  }}
  await assert.rejects(createApp({ ...config, mode: 'production' }, undefined, auth, undefined, undefined,
    { outbox }), /local Core/)
  await assert.rejects(createApp({ ...config, host: '0.0.0.0' }, undefined, auth, undefined, undefined,
    { outbox }), /local Core/)
  const registration = { ...auth, outbox, screenPassword: async () => 'A'.repeat(35) + ':0',
    termsVersion: 'terms', privacyVersion: 'privacy' }
  app = await createApp(config, registration, auth, undefined, undefined, { outbox })
  await app.listen(0, '127.0.0.1')
  const endpoint = (await app.getUrl()) + '/api/v1/auth/'
  const post = (path, body, jar, from = origin) => fetch(endpoint + path, { method: 'POST',
    headers: { origin: from, 'content-type': 'application/json',
      ...(jar && { cookie: jar.cookie, 'x-csrf-token': jar.csrf }) }, body: JSON.stringify(body),
  })
  const signedIn = (identifier) => post('login', { identifier, password })
  const login = async identifier => {
    const response = await signedIn(identifier)
    assert.equal(response.status, 200)
    return { csrf: (await response.json()).csrf, cookie: response.headers.getSetCookie().map(x => x.split(';')[0]).join('; ') }
  }
  const request = (email, jar, from) => post('request-email-change', { email }, jar, from)
  const confirm = (token, jar, from) => post('confirm-email-change', { token }, jar, from)
  const me = jar => fetch(endpoint + 'me', { headers: { cookie: jar.cookie } })
  const row = id => accounts.findById(id).lean()
  const messages = []
  const sent = { send: async message => { messages.push(message); return 'mock-id' } }
  const drain = async () => { while (await outbox.deliverNext(sent)) {} }
  const latestToken = () => {
    const message = messages.findLast(m => m.subject === 'Confirm your Salimon email change')
    const url = new URL(message.text.match(/http[^\s]+/)[0])
    assert.equal(url.pathname, '/api/v1/auth/confirm-email-change')
    assert.equal(url.search, '')
    return new URLSearchParams(url.hash.slice(1)).get('token')
  }
  const sendProposal = async (address, jar) => {
    const response = await request(address, jar)
    assert.equal(response.status, 202)
    await drain()
    return { token: latestToken(), body: await response.json() }
  }

  const stale = await login('first@example.test')
  advance(10 * 60_000)
  assert.equal((await request('stale@example.test', stale)).status, 202)
  assert.equal(await tokens.countDocuments({ accountId: first.id, addressKey: 'stale@example.test' }), 0)
  const owner = await login('first@example.test')
  assert.equal((await request('bad-origin@example.test', owner, 'http://other.example')).status, 403)
  assert.equal((await request('no-csrf@example.test', { ...owner, csrf: '' })).status, 403)
  assert.equal((await confirm(legacy, owner)).status, 400)
  failKind = 'email-change'
  const failed = await request('queue-failure@example.test', owner)
  assert.equal(failed.status, 202)
  assert.equal(await tokens.countDocuments({ accountId: first.id, addressKey: 'queue-failure@example.test' }), 0)
  failKind = undefined
  const earlier = await sendProposal('earlier@example.test', owner)
  assert.deepEqual(earlier.body, await failed.json())

  // Replace an already-issued address. A permanent delivery failure on
  // the replacement is exercised on a separate account below.
  const secondSession = await login('first@example.test')
  const proposed = await sendProposal('Updated@Example.Test', owner)
  assert.equal((await request('rate-limited@example.test', owner)).status, 202)
  assert.equal(await tokens.countDocuments({ addressKey: 'rate-limited@example.test' }), 0)
  const active = await tokens.findOne({ tokenHash: hashToken(proposed.token) }).lean()
  assert.equal(+active.expiresAt - +active.createdAt, hour)
  assert.equal(active.addressKey, 'updated@example.test')
  assert.equal(await tokens.countDocuments({ tokenHash: hashToken(earlier.token) }), 0)
  assert.equal((await confirm(earlier.token, owner)).status, 400)
  assert.equal((await confirm(proposed.token, secondSession)).status, 400)
  assert.equal((await confirm(proposed.token, { ...owner, csrf: '' })).status, 403)
  assert.equal((await signedIn('updated@example.test')).status, 401)
  assert.equal((await signedIn('first@example.test')).status, 200)
  const previous = await row(first.id)
  assert.equal(previous.emailKey, 'first@example.test')
  const recovery = await actionTokens(repository.models, clock).issue({
    purpose: 'reset', accountId: first.id, addressKey: previous.emailKey,
  })

  failKind = 'email-changed'
  assert.equal((await confirm(proposed.token, owner)).status, 503)
  assert.equal((await row(first.id)).emailKey, previous.emailKey)
  assert.equal((await tokens.findOne({ tokenHash: active.tokenHash })).consumedAt, null)
  assert.equal((await me(secondSession)).status, 200)
  assert.ok(await tokens.exists({ tokenHash: recovery.tokenHash }))
  failKind = undefined
  assert.equal((await confirm(proposed.token, owner, config.apiPublicUrl)).status, 204)
  assert.equal((await confirm(proposed.token, owner)).status, 400)
  const updated = await row(first.id)
  assert.equal(updated.emailKey, 'updated@example.test')
  assert.equal(+updated.verificationDeadline, +previous.verificationDeadline)
  assert.equal(+updated.emailVerifiedAt, +now)
  assert.equal(updated.nextVerificationReminderAt, undefined)
  assert.equal(await tokens.countDocuments({ tokenHash: recovery.tokenHash }), 0)
  assert.equal((await me(owner)).status, 200)
  assert.equal((await me(secondSession)).status, 401)
  assert.equal(await sessions.countDocuments({ accountId: first.id, revokedAt: null }), 1)
  await drain()
  const notice = messages.find(message => message.subject === 'Your Salimon email address was changed')
  assert.equal(notice.to, 'first@example.test')
  assert.doesNotMatch(notice.text + notice.html, /updated@example|href|token/i)
  assert.equal((await signedIn('first@example.test')).status, 401)
  assert.equal((await signedIn('updated@example.test')).status, 200)

  const j4 = await login('fourth@example.test')
  assert.equal((await request('undeliverable@example.test', j4)).status, 202)
  await outbox.deliverNext({ send: async () => { throw new PermanentMailFailure('synthetic bounce') } })
  assert.ok(await repository.models.outbox.exists({ accountId: fourth.id, kind: 'email-change', status: 'failed' }))
  const corrected = await sendProposal('corrected@example.test', j4)
  const landing = await fetch(endpoint + 'confirm-email-change')
  assert.equal(landing.headers.get('referrer-policy'), 'no-referrer')
  assert.match(await landing.text(), /location\.hash/)
  assert.equal((await post('correct-unverified-email', {
    email: 'fourth@example.test', newEmail: 'fixed@example.test', password,
  })).status, 202)
  assert.equal(await tokens.countDocuments({ tokenHash: hashToken(corrected.token) }), 0)
  assert.equal((await confirm(corrected.token, j4)).status, 400)
  assert.equal((await row(fourth.id)).emailKey, 'fixed@example.test')
  advance(24 * hour)
  const expiryOwner = await login('fixed@example.test')
  const expiring = await sendProposal('expiring@example.test', expiryOwner)
  assert.equal((await row(fourth.id)).emailKey, 'fixed@example.test')
  advance(hour)
  assert.equal((await confirm(expiring.token, expiryOwner)).status, 400)
  assert.equal((await row(fourth.id)).emailKey, 'fixed@example.test')

  const j2 = await login('second@example.test')
  const j3 = await login('third@example.test')
  const occupied = await sendProposal('updated@example.test', j2)
  assert.equal((await confirm(occupied.token, j2)).status, 400)
  assert.equal((await row(second.id)).emailKey, 'second@example.test')
  assert.equal((await tokens.findOne({ tokenHash: hashToken(occupied.token) })).consumedAt, null)
  const firstRace = await sendProposal('shared@example.test', j2)
  const secondRace = await sendProposal('SHARED@example.test', j3)
  assert.deepEqual(occupied.body, firstRace.body)
  assert.deepEqual(secondRace.body, firstRace.body)
  assert.notEqual(firstRace.token, secondRace.token)
  const outcomes = await Promise.all([confirm(firstRace.token, j2), confirm(secondRace.token, j3)])
  assert.deepEqual(outcomes.map(x => x.status).sort(), [204, 400])
  assert.equal(await accounts.countDocuments({ emailKey: 'shared@example.test' }), 1)
  const loser = outcomes[0].status === 400 ? [second.id, firstRace.token, 'second@example.test']
    : [third.id, secondRace.token, 'third@example.test']
  assert.equal((await row(loser[0])).emailKey, loser[2])
  assert.equal((await tokens.findOne({ tokenHash: hashToken(loser[1]) })).consumedAt, null)
})
