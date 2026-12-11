const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { openAccountRepository } = require('../dist/accounts/repository')
const { hashNewPassword } = require('../dist/auth/password')
const { hashToken, randomToken } = require('../dist/auth/tokens')
const { createOutbox } = require('../dist/mail/outbox')
const { ACCOUNT_LIFECYCLE } = require('../dist/account-lifecycle/controller')
const { purgeDueAccounts } = require('../dist/account-lifecycle/purge')

test('local deletion, bounded recovery and terminal cleanup preserve account ownership', { timeout: 25000 }, async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_deletion_test_' + randomUUID().replaceAll('-', '')
  let now = new Date()
  const clock = { now: () => now }
  const hour = 3_600_000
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
  const { accounts, tokens, identities, sessions, refreshReceipts, outbox: jobs, events, reservations } = repository.models
  const password = 'synthetic lifecycle password'
  const replacement = 'synthetic replacement password'
  const screenPassword = async () => 'A'.repeat(35) + ':0'
  const passwordHash = await hashNewPassword(password, screenPassword)
  const seed = (username, email, verified = true) => repository.transaction(async session => {
    const account = await repository.insertAccount({ username, email, termsVersion: 'terms', privacyVersion: 'privacy' }, session)
    await accounts.updateOne({ _id: account.id }, { $set: {
      passwordHash, ...(verified && { emailVerifiedAt: now }),
    } }, { session })
    await identities.create([{ accountId: account.id, issuer: 'https://mock.example.test', subject: username, createdAt: now }], { session })
    return account
  })
  const first = await seed('FirstScout', 'first@example.test')
  const second = await seed('SecondScout', 'second@example.test', false)
  const third = await seed('ThirdScout', 'third@example.test')
  const fourth = await seed('FourthScout', 'fourth@example.test')
  await repository.applyIndexes()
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
    if (mail.kind === failKind) throw new Error('synthetic notification queue failure')
    return durable.enqueue(mail, session)
  }}
  const registration = { ...auth, outbox, screenPassword, termsVersion: 'terms', privacyVersion: 'privacy' }
  const lifecycleOptions = { outbox, screenPassword }
  await assert.rejects(createApp({ ...config, mode: 'production' }, registration, auth,
    undefined, lifecycleOptions, undefined, lifecycleOptions), /local Core/)
  app = await createApp(config, registration, auth, undefined, lifecycleOptions, undefined, lifecycleOptions)
  await app.listen(0, '127.0.0.1')
  const lifecycle = app.get(ACCOUNT_LIFECYCLE)
  const endpoint = (await app.getUrl()) + '/api/v1/auth/'
  const post = (path, body, jar, from = origin) => fetch(endpoint + path, {
    method: 'POST', headers: { origin: from, 'content-type': 'application/json',
      ...(jar && { cookie: jar.cookie, 'x-csrf-token': jar.csrf }) }, body: JSON.stringify(body),
  })
  const requestLogin = (identifier, value = password) => post('login', { identifier, password: value })
  const login = async (identifier, value) => {
    const response = await requestLogin(identifier, value)
    assert.equal(response.status, 200)
    return { csrf: (await response.json()).csrf, cookie: response.headers.getSetCookie().map(x => x.split(';')[0]).join('; ') }
  }
  const register = (username, email) => post('register', { username, email, password, captcha: 'test',
    termsVersion: 'terms', privacyVersion: 'privacy' })
  const remove = (jar, confirm = true) => post('delete-account', { confirm }, jar)
  const reactivate = (token, more = {}) => post('reactivate-account', { token, ...more })
  const lookup = id => accounts.findById(id).lean()
  const me = jar => fetch(endpoint + 'me', { headers: { cookie: jar.cookie } })
  const messages = []
  const drain = async () => {
    await lifecycle.waitForRecovery()
    while (await outbox.deliverNext({ send: async message => { messages.push(message); return 'mock-id' } })) {}
  }
  const latestToken = address => {
    const message = messages.findLast(m => m.to === address && m.subject === 'Recover your Salimon account')
    const link = new URL(message.text.match(/http[^\s]+/)[0])
    assert.equal(link.search, '')
    return new URLSearchParams(link.hash.slice(1)).get('token')
  }
  const recoveryRequest = async identifier => {
    const result = await post('request-reactivation', { identifier })
    assert.equal(result.status, 202)
    const body = await result.json()
    await drain()
    return body
  }

  const stale = await login('FirstScout')
  advance(600_000)
  assert.equal((await remove(stale)).status, 400)
  const owner = await login('FirstScout')
  assert.equal((await remove(owner, false)).status, 400)
  assert.equal((await remove({ ...owner, csrf: '' })).status, 403)
  failKind = 'account-deleted'
  assert.equal((await remove(owner)).status, 503)
  assert.equal((await lookup(first.id)).status, 'active')
  assert.equal((await me(stale)).status, 200)
  failKind = undefined
  const deletion = await remove(owner)
  assert.equal(deletion.status, 200)
  assert.match(deletion.headers.getSetCookie()[0], /Max-Age=0/)
  const deleted = await deletion.json()
  assert.equal(+new Date(deleted.deletionDeadline) - +now, 28 * 24 * hour)
  assert.equal(deleted.recoveryProof, undefined)
  assert.equal((await me(stale)).status, 401)
  assert.equal((await me(owner)).status, 401)
  assert.equal(await identities.countDocuments({ accountId: first.id }), 1)
  await drain()
  assert.ok(messages.some(m => m.to === 'first@example.test' && m.subject.includes('scheduled for deletion')))

  const denied = await requestLogin('FirstScout')
  const unknown = await requestLogin('UnknownScout')
  assert.equal(denied.status, 401)
  assert.deepEqual(await denied.json(), await unknown.json())
  await drain()
  const loginLink = latestToken('first@example.test')
  const duplicate = await register('DuplicateScout', 'first@example.test')
  assert.equal(duplicate.status, 202)
  await drain()
  const registrationLink = latestToken('first@example.test')
  assert.notEqual(registrationLink, loginLink)
  assert.equal(await accounts.countDocuments({ usernameKey: 'duplicatescout' }), 0)
  assert.equal((await reactivate(loginLink)).status, 400)
  assert.equal((await post('forgot-password', { email: 'first@example.test' })).status, 202)
  await drain()
  const resetLink = latestToken('first@example.test')
  assert.notEqual(registrationLink, resetLink)
  assert.equal(await tokens.countDocuments({ accountId: first.id, purpose: 'reset' }), 0)
  failKind = 'account-reactivated'
  assert.equal((await reactivate(resetLink)).status, 503)
  assert.equal((await lookup(first.id)).status, 'deleted')
  assert.equal((await tokens.findOne({ tokenHash: hashToken(resetLink) })).consumedAt, null)
  failKind = undefined
  const restored = await Promise.all([reactivate(resetLink), reactivate(resetLink)])
  assert.deepEqual(restored.map(r => r.status).sort(), [204, 400])
  assert.deepEqual(restored.find(r => r.status === 204).headers.getSetCookie(), [])
  assert.equal((await lookup(first.id)).status, 'active')
  assert.equal(await identities.countDocuments({ accountId: first.id }), 1)
  assert.equal(await sessions.countDocuments({ accountId: first.id, revokedAt: null }), 0)
  assert.equal(+((await lookup(first.id)).verificationDeadline), +first.verificationDeadline)
  await drain()
  assert.ok(messages.some(m => m.to === 'first@example.test' && m.subject.includes('reactivated')))

  const protectedDeletion = await remove(await login('SecondScout'))
  const { recoveryProof } = await protectedDeletion.json()
  assert.match(recoveryProof, /^[A-Za-z0-9_-]{43}$/)
  assert.equal((await accounts.findById(second.id).select('+deletionProofHash')).deletionProofHash, hashToken(recoveryProof))
  assert.deepEqual(await recoveryRequest('second@example.test'), await recoveryRequest('missing@example.test'))
  const unverifiedLink = latestToken('second@example.test')
  assert.equal((await reactivate(unverifiedLink)).status, 400)
  assert.equal((await reactivate(unverifiedLink, { proof: randomToken(), password: replacement })).status, 400)
  assert.equal((await reactivate(unverifiedLink, { proof: recoveryProof, password: replacement })).status, 204)
  assert.ok((await lookup(second.id)).emailVerifiedAt)
  assert.equal(await identities.countDocuments({ accountId: second.id }), 0)
  assert.equal((await requestLogin('SecondScout')).status, 401)
  await login('SecondScout', replacement)

  const thirdDeletion = await (await remove(await login('ThirdScout'))).json()
  await events.create({ kind: 'synthetic', accountId: third.id, createdAt: now })
  const fourthDeletion = await (await remove(await login('FourthScout'))).json()
  await recoveryRequest('third@example.test')
  const expired = latestToken('third@example.test')
  advance(hour)
  assert.equal((await reactivate(expired)).status, 400)
  now = new Date(+new Date(fourthDeletion.deletionDeadline) - 1)
  await recoveryRequest('fourth@example.test')
  const beforeBoundary = latestToken('fourth@example.test')
  assert.deepEqual(await Promise.all([purgeDueAccounts(repository, clock), reactivate(beforeBoundary).then(r => r.status)]), [0, 204])
  await recoveryRequest('third@example.test')
  const atBoundary = latestToken('third@example.test')
  now = new Date(thirdDeletion.deletionDeadline)
  assert.deepEqual(await Promise.all([purgeDueAccounts(repository, clock), reactivate(atBoundary).then(r => r.status)]), [1, 400])
  assert.equal(await purgeDueAccounts(repository, clock), 0)
  assert.equal(await lookup(third.id), null)
  for (const model of [identities, sessions, refreshReceipts, tokens, jobs, events]) {
    assert.equal(await model.countDocuments({ accountId: third.id }), 0)
  }
  const reserved = await reservations.findById('thirdscout').lean()
  assert.ok(reserved)
  assert.deepEqual(Object.keys(reserved).filter(key => key !== '__v'), ['_id'])
  assert.equal((await register('ThirdScout', 'other@example.test')).status, 202)
  assert.equal(await accounts.countDocuments({ emailKey: 'other@example.test' }), 0)
  assert.equal((await register('NewScout', 'third@example.test')).status, 202)
  assert.ok(await accounts.exists({ emailKey: 'third@example.test', usernameKey: 'newscout' }))
  await identities.create({ accountId: first.id, issuer: 'https://mock.example.test', subject: 'ThirdScout', createdAt: now })
})
