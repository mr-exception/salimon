const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { lockGameplaySession } = require('../dist/accounts/gameplay-session')
const { endExpiredAccounts } = require('../dist/accounts/provisional')
const { openAccountRepository } = require('../dist/accounts/repository')
const { createOutbox } = require('../dist/mail/outbox')

const hour = 3_600_000
const day = 24 * hour
const password = 'synthetic provisional password'

test('an unverified account ends at its deadline or when the owner of its address asks', { timeout: 40_000 }, async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_provisional_test_' + randomUUID().replaceAll('-', '')
  let now = new Date()
  const clock = { now: () => now }
  const advance = ms => { now = new Date(+now + ms) }
  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase }, clock)
  const client = new MongoClient(mongodbUri)
  const db = client.db(mongodbDatabase)
  let app
  t.after(async () => {
    try {
      await app?.close()
      await repository.close()
      await db.dropDatabase()
    } finally { await client.close() }
  })
  await repository.applyIndexes()
  const { accounts, reservations, tokens, outbox: jobs, sessions, limits } = repository.models
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  const config = loadConfig({ NODE_ENV: 'test', CLIENT_PUBLIC_URL: 'http://localhost:5173' })
  const outbox = createOutbox(repository.models, randomBytes(32), randomBytes(32), clock)
  const auth = { repository, clock, abuseKey: randomBytes(32), csrfKey: randomBytes(32), validateCaptcha: async () => true,
    keyring: { issuer: 'https://core.example.test', audience: 'fixture', activeKeyId: 'key', privateKey, publicKeys: new Map([['key', publicKey]]) } }
  const lifecycle = { outbox, screenPassword: async () => 'A'.repeat(35) + ':0' }
  app = await createApp(config, { ...auth, ...lifecycle, termsVersion: 'terms', privacyVersion: 'privacy' }, auth, undefined, lifecycle, undefined, lifecycle)
  await app.listen(0, '127.0.0.1')
  const endpoint = (await app.getUrl()) + '/api/v1/auth/'

  const post = (path, body, { jar, from = config.clientPublicUrl } = {}) => fetch(endpoint + path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(from && { origin: from }), ...(jar && { cookie: jar.cookie, 'x-csrf-token': jar.csrf }) } })
  const me = async jar => (await fetch(endpoint + 'me', { headers: { cookie: jar.cookie } })).status
  async function register(username, email) {
    await limits.deleteMany({}) // All of this comes from one address, which may only register five times an hour.
    const response = await post('register', { username, email, password, captcha: 'test', termsVersion: 'terms', privacyVersion: 'privacy' })
    assert.equal(response.status, 202)
    return response.json()
  }
  async function signIn(identifier) {
    const response = await post('login', { identifier, password })
    if (response.status !== 200) return response.status
    return { csrf: (await response.json()).csrf, cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') }
  }
  const find = username => accounts.findOne({ usernameKey: username.toLowerCase() }).lean()
  /** The token in the newest mail of this kind, or undefined if none came. */
  async function mailed(kind, to) {
    let found
    while (await outbox.deliverNext({ send: async message => {
      const url = message.text.match(/https?:\/\/\S+/)?.[0]
      if (message.to === to && url?.includes(`/${kind}#`)) found = new URLSearchParams(new URL(url).hash.slice(1)).get('token')
      return 'mock-id'
    } })) {}
    return found
  }
  /** Nothing that signs in may outlive an account. Its game does, under an ID that belongs to nobody. */
  async function assertGone({ _id, usernameKey }) {
    assert.equal(await accounts.exists({ _id }), null)
    assert.equal(await reservations.exists({ _id: usernameKey }), null)
    for (const name of ['auth_identities', 'sessions', 'refresh_receipts', 'auth_tokens', 'mail_outbox', 'auth_events', 'oidc_flows']) {
      assert.equal(await db.collection(name).countDocuments({ accountId: _id }), 0, name)
    }
    assert.deepEqual(await db.collection('characters').findOne({ accountId: _id }), { _id: 'run-' + _id, accountId: _id, status: 'alive' })
  }
  async function play(account) {
    await db.collection('characters').insertOne({ _id: 'run-' + account._id, accountId: account._id, status: 'alive' })
    await db.collection('auth_identities').insertOne({ _id: randomUUID(), accountId: account._id, issuer: 'https://mock.example.test', subject: account._id, createdAt: now })
  }

  await t.test('the owner of the address frees it and gets nothing of the old account', async () => {
    const first = await register('PirateScout', 'owner@example.test')
    const pirate = await find('PirateScout')
    const jar = await signIn('PirateScout')
    await play(pirate)
    assert.deepEqual(await register('RightfulScout', 'owner@example.test'), first)
    assert.equal(await find('RightfulScout'), null)
    const token = await mailed('reclaim-email', 'owner@example.test')
    const page = await fetch(endpoint + 'reclaim-email')
    assert.match(page.headers.get('content-security-policy'), /script-src 'sha256-/)
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(await me(jar), 200) // Neither the mail nor the page does anything alone.

    for (const [body, status, options] of [
      [{ token }, 400], [{ token, confirm: false }, 400], [{ token, confirm: true, accountId: pirate._id }, 400],
      [{ token: 'x'.repeat(43), confirm: true }, 400], [{ token, confirm: true }, 403, { from: 'https://other.example.test' }],
      [{ token, confirm: true }, 403, { from: '' }], [{ token, confirm: true }, 204, { from: config.apiPublicUrl }], [{ token, confirm: true }, 400],
    ]) assert.equal((await post('reclaim-email', body, options)).status, status, JSON.stringify(body))
    await assertGone(pirate)
    assert.equal(await me(jar), 401)
    assert.equal(await signIn('PirateScout'), 401)

    await register('PirateScout', 'owner@example.test')
    const rightful = await find('PirateScout')
    assert.notEqual(rightful._id, pirate._id)
    assert.equal(await db.collection('characters').countDocuments({ accountId: rightful._id }), 0)
    assert.equal(await me(jar), 401)
  })

  await t.test('a verified account never loses its address, whoever is first', async () => {
    await register('SteadyScout', 'steady@example.test')
    const steady = await find('SteadyScout')
    const verification = await mailed('verify-email', 'steady@example.test')
    await register('OtherScout', 'steady@example.test')
    const reclaim = await mailed('reclaim-email', 'steady@example.test')
    // A token of one kind is worth nothing as the other.
    assert.equal((await post('reclaim-email', { token: verification, confirm: true })).status, 400)
    const jar = await signIn('SteadyScout')
    assert.equal((await post('verify-email', { token: reclaim }, { jar })).status, 400)
    const [verified, reclaimed] = await Promise.all([post('verify-email', { token: verification }, { jar }), post('reclaim-email', { token: reclaim, confirm: true })])
    if (reclaimed.status === 204) {
      assert.ok([400, 401].includes(verified.status))
      assert.equal(await accounts.exists({ _id: steady._id }), null)
      await register('SteadyScout', 'steady@example.test')
      await accounts.updateOne({ usernameKey: 'steadyscout' }, { $set: { emailVerifiedAt: now } })
    } else {
      assert.deepEqual([verified.status, reclaimed.status], [200, 400])
      assert.ok((await find('SteadyScout')).emailVerifiedAt)
    }
    await tokens.deleteMany({})
    await register('OtherScout', 'steady@example.test')
    assert.equal(await mailed('reclaim-email', 'steady@example.test'), undefined)
    assert.equal(await tokens.countDocuments({ purpose: 'email-reclaim' }), 0)
  })

  await t.test('the offer is limited, expires, and only the newest link counts', async () => {
    await register('BusyScout', 'busy@example.test')
    await register('NextScout', 'busy@example.test')
    const older = await mailed('reclaim-email', 'busy@example.test')
    const again = () => post('register', { username: 'NextScout', email: 'busy@example.test', password, captcha: 'test', termsVersion: 'terms', privacyVersion: 'privacy' })
    for (const more of [true, true, false]) {
      assert.equal((await again()).status, 202)
      const found = await mailed('reclaim-email', 'busy@example.test')
      assert.equal(!!found, more)
    }
    assert.equal((await post('reclaim-email', { token: older, confirm: true })).status, 400)
    await register('NextScout', 'busy@example.test')
    const newest = await mailed('reclaim-email', 'busy@example.test')
    advance(hour)
    assert.equal((await post('reclaim-email', { token: newest, confirm: true })).status, 400)
    assert.ok(await find('BusyScout'))
  })

  await t.test('the deadline ends access without any sweep, and frees the name and the address', async () => {
    await register('LateScout', 'late@example.test')
    const late = await find('LateScout')
    await play(late)
    advance(6.9 * day)
    const jar = await signIn('LateScout')
    await post('resend-verification', { email: 'late@example.test' })
    const token = await mailed('verify-email', 'late@example.test')
    const { sessionId } = await (await fetch(endpoint + 'me', { headers: { cookie: jar.cookie } })).json()
    const maySail = () => client.withSession(session => session.withTransaction(() => lockGameplaySession(db, session, late._id, sessionId, now)))
    now = new Date(+late.verificationDeadline - 1)
    assert.equal(await me(jar), 200)
    assert.equal(await maySail(), true)
    now = late.verificationDeadline
    assert.equal(await me(jar), 401)
    assert.equal(await maySail(), false)
    assert.equal(await signIn('LateScout'), 401)
    assert.equal((await post('refresh', {}, { jar })).status, 401)
    assert.equal((await post('verify-email', { token }, { jar })).status, 401)
    assert.equal((await post('delete-account', { confirm: true }, { jar })).status, 401)
    assert.ok(await accounts.exists({ _id: late._id }))

    await register('latescout', 'late@example.test')
    const next = await find('LateScout')
    assert.notEqual(next._id, late._id)
    assert.equal(next.username, 'latescout')
    assert.equal(await accounts.exists({ _id: late._id }), null)
    assert.equal(await db.collection('characters').countDocuments({ accountId: next._id }), 0)
    assert.equal(await sessions.countDocuments({ accountId: late._id }), 0)
  })

  await t.test('a deleted unverified account cannot outlive its deadline', async () => {
    await register('LeavingScout', 'leaving@example.test')
    const leaving = await find('LeavingScout')
    const answer = await (await post('delete-account', { confirm: true }, { jar: await signIn('LeavingScout') })).json()
    assert.equal(+new Date(answer.deletionDeadline), +leaving.verificationDeadline)
    // Before this rule a deletion always waited for 28 days.
    await accounts.updateOne({ _id: leaving._id }, { $set: { deletionDeadline: new Date(+now + 28 * day) } })
  })

  await t.test('the sweep is bounded and repeatable, and leaves verified and suspended accounts alone', async () => {
    await endExpiredAccounts(repository, clock)
    const before = await find('LeavingScout')
    await repository.transaction(async session => {
      for (let index = 0; index < 24; index++) {
        await repository.insertAccount({ username: 'idle_' + index, email: `idle${index}@example.test`, termsVersion: 'terms', privacyVersion: 'privacy' }, session)
      }
    })
    await accounts.updateOne({ usernameKey: 'idle_0' }, { $set: { emailVerifiedAt: now } })
    await accounts.updateOne({ usernameKey: 'idle_1' }, { $set: { status: 'suspended' } })
    await accounts.collection.updateOne({ usernameKey: 'idle_2' }, { $set: { emailVerifiedAt: null } })
    now = new Date(Math.max(...(await accounts.find().lean()).map(account => +account.verificationDeadline)))
    const kept = await accounts.countDocuments({ $or: [{ emailVerifiedAt: { $type: 'date' } }, { status: 'suspended' }] })
    const due = await accounts.countDocuments() - kept
    assert.ok(due > 20 && due < 40)
    const [one, two] = await Promise.all([endExpiredAccounts(repository, clock), endExpiredAccounts(repository, clock)])
    assert.equal(one + two, 20) // Both looked at the same twenty.
    assert.equal(await endExpiredAccounts(repository, clock), due - 20)
    assert.equal(await endExpiredAccounts(repository, clock), 0)
    assert.equal(await accounts.countDocuments(), kept)
    assert.equal(await reservations.countDocuments(), kept)
    assert.ok(before && !await find('LeavingScout'))
    assert.ok(await reservations.exists({ _id: 'idle_0' }) && await reservations.exists({ _id: 'idle_1' }))
    assert.equal((await register('idle_0', 'fresh@example.test')).message.length > 0, true)
    assert.equal(await accounts.exists({ emailKey: 'fresh@example.test' }), null)
    assert.equal(await jobs.countDocuments({ accountId: before._id }), 0)
  })
})
