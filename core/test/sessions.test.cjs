const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const test = require('node:test')
const { MongoClient } = require('mongodb')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { openAccountRepository } = require('../dist/accounts/repository')
const { hashNewPassword } = require('../dist/auth/password')
const { authAbuse } = require('../dist/auth/abuse')
const { createOutbox } = require('../dist/mail/outbox')
const { hashToken } = require('../dist/auth/tokens')
const { accessLifetime, refreshLifetime, suspendAccount } = require('../dist/sessions/service')

test('local account session API on a replica set', { timeout: 20000 }, async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_session_test_' + randomUUID().replaceAll('-', '')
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
  const passwordHash = await hashNewPassword(password, async () => 'A'.repeat(35) + ':0')
  async function seed(username, email) {
    return repository.transaction(async session => {
      const account = await repository.insertAccount({ username, email, termsVersion: 'terms', privacyVersion: 'privacy' }, session)
      await repository.models.accounts.updateOne({ _id: account.id }, { $set: { passwordHash } }, { session })
      return account
    })
  }
  const first = await seed('FirstScout', 'first@example.test')
  const second = await seed('SecondScout', 'second@example.test')
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const origin = 'http://localhost:5173'
  const options = {
    repository, clock, abuseKey: randomBytes(32), csrfKey: randomBytes(32),
    keyring: { issuer: 'https://core.example.test', audience: 'fixture', activeKeyId: 'current',
      privateKey, publicKeys: new Map([['current', publicKey]]) },
    validateCaptcha: async (token, action) => token === 'fixture-captcha' && action === 'login',
  }
  const durable = createOutbox(repository.models, randomBytes(32), randomBytes(32), clock)
  let failNotice = false
  options.securityOutbox = { ...durable, enqueue: async (mail, session) => {
    if (failNotice) throw new Error('synthetic security notice queue failure')
    return durable.enqueue(mail, session)
  }}
  const config = loadConfig({ NODE_ENV: 'test', CLIENT_PUBLIC_URL: origin })
  await assert.rejects(createApp({ ...config, mode: 'production' }, undefined, options), /local Core/)
  await assert.rejects(createApp({ ...config, host: '0.0.0.0' }, undefined, options), /local Core/)
  app = await createApp(config, undefined, options)
  await app.listen(0, '127.0.0.1')
  const endpoint = (await app.getUrl()) + '/api/v1/auth/'
  async function call(path, { method = 'GET', jar, body, from = origin, csrf, requestId } = {}) {
    const headers = {}
    if (from !== null) headers.origin = from
    if (jar) headers.cookie = jar.cookie
    if (csrf) headers['x-csrf-token'] = csrf
    if (requestId) headers['x-refresh-request'] = requestId
    if (body) headers['content-type'] = 'application/json'
    return fetch(endpoint + path, { method, headers, body: body && JSON.stringify(body) })
  }
  async function parseJar(response) {
    assert.equal(response.status, 200)
    const fields = response.headers.getSetCookie()
    assert.equal(fields.length, 2)
    for (const field of fields) {
      assert.match(field, /Path=\/; HttpOnly; Secure; SameSite=Strict/)
      assert.ok(!field.includes('Domain='))
    }
    assert.match(fields[0], /Max-Age=21600$/)
    assert.match(fields[1], /Max-Age=604800$/)
    const { csrf } = await response.json()
    const cookies = fields.map(field => field.split(';')[0])
    return { cookie: cookies.join('; '), csrf, refresh: cookies[1].split('=')[1] }
  }
  const login = (identifier, extra = {}) => call('login', { method: 'POST', body: { identifier, password }, ...extra })
  const refresh = (jar, requestId, extra = {}) => call('refresh', { method: 'POST', jar, requestId, csrf: jar.csrf, ...extra })
  const advance = ms => { now = new Date(+now + ms) }

  assert.equal((await login('FirstScout', { from: null })).status, 403)
  assert.equal((await login('FirstScout', { from: origin + '.example.test' })).status, 403)
  const unknown = await login('UnknownScout')
  const wrong = await login('FirstScout', { body: { identifier: 'FirstScout', password: 'synthetic wrong password' } })
  assert.equal(wrong.status, 401)
  assert.equal(unknown.status, 401)
  assert.deepEqual(await wrong.json(), await unknown.json())
  for (let attempt = 1; attempt < 5; attempt++) {
    assert.equal((await login('first@example.test', { body: { identifier: 'FIRSTSCOUT', password: 'synthetic wrong password' } })).status, 401)
  }
  assert.equal((await login('FirstScout')).status, 401)
  advance(1000)
  assert.equal((await login('FirstScout')).status, 401)
  advance(2000)
  const { accounts, outbox: jobs, events } = repository.models
  const signIn = { body: { identifier: 'FirstScout', password, captcha: 'fixture-captcha' } }
  await accounts.updateOne({ _id: first.id }, { $set: { emailVerifiedAt: now } })
  assert.equal(await jobs.countDocuments({ kind: 'suspicious-login' }), 0)
  failNotice = true
  assert.equal((await login('FirstScout', signIn)).status, 503)
  assert.equal(await repository.models.sessions.countDocuments({ accountId: first.id }), 0)
  assert.equal(await events.countDocuments({ kind: 'suspicious-login' }), 0)
  failNotice = false
  advance(60_000)
  const primary = await parseJar(await login('FirstScout', { body: { identifier: 'FirstScout', password, captcha: 'fixture-captcha' } }))
  const sibling = await parseJar(await login('FIRST@EXAMPLE.TEST'))
  const outsider = await parseJar(await login('SecondScout'))
  assert.equal(await jobs.countDocuments({ kind: 'suspicious-login' }), 1)
  // Synthetic existing policy state produces another successful challenged
  // sign-in during the mail cooldown. It has an audit event but no second mail.
  const abuse = authAbuse(repository.models, options.abuseKey, clock)
  for (let attempt = 0; attempt < 5; attempt++) await abuse.take('login', 'account', first.id)
  advance(1000)
  const additional = await parseJar(await login('FirstScout', signIn))
  assert.equal((await call('logout', { method: 'POST', jar: additional, csrf: additional.csrf })).status, 204)
  assert.equal(await events.countDocuments({ kind: 'suspicious-login', accountId: first.id }), 2)
  const notices = []
  assert.equal(await durable.deliverNext({ send: async mail => { notices.push(mail); return 'mock-notice' } }), true)
  assert.equal(await durable.deliverNext({ send: async () => assert.fail('Unexpected duplicate notice') }), false)
  assert.equal(notices[0].to, 'first@example.test')
  assert.match(notices[0].subject, /extra security check/)
  assert.doesNotMatch(notices[0].text + notices[0].html, /https?:|href|fixture-captcha|synthetic password/i)
  await accounts.updateOne({ _id: first.id }, { $unset: { emailVerifiedAt: 1 } })

  const me = await (await call('me', { jar: primary })).json()
  assert.equal(me.accountAccess, true)
  assert.equal(me.gameplayAccess, true)
  assert.equal(me.csrf, primary.csrf)
  const list = await (await call('sessions', { jar: primary })).json()
  assert.equal(list.length, 2)
  assert.equal(list.filter(row => row.current).length, 1)
  assert.ok(list.every(row => !Object.hasOwn(row, 'refreshHash')))
  assert.equal((await call('csrf', { jar: primary, from: 'https://other.example.test' })).status, 403)
  assert.equal((await refresh(primary, randomUUID(), { csrf: null })).status, 403)
  assert.equal((await refresh(primary, randomUUID(), { csrf: sibling.csrf })).status, 401)
  assert.equal((await refresh(primary, randomUUID(), { from: null })).status, 403)

  // Successful refresh after JWT expiry receives a new rolling seven-day deadline.
  advance(accessLifetime)
  assert.equal((await call('me', { jar: primary })).status, 401)
  const bootstrap = await (await call('csrf', { jar: primary })).json()
  assert.equal(bootstrap.csrf, primary.csrf)
  const flight = randomUUID()
  const competitors = await Promise.all([refresh(primary, flight), refresh(primary, flight)])
  assert.deepEqual(competitors.map(response => response.status).sort(), [200, 409])
  const conflict = competitors.find(response => response.status === 409)
  assert.deepEqual(conflict.headers.getSetCookie(), [])
  const rotated = await parseJar(competitors.find(response => response.status === 200))
  assert.notEqual(rotated.refresh, primary.refresh)
  const stored = await repository.models.sessions.findById(me.sessionId).lean()
  assert.equal(+stored.expiresAt, +now + refreshLifetime)
  assert.equal(stored.refreshHash, hashToken(rotated.refresh))
  const receipt = await repository.models.refreshReceipts.findById(hashToken(primary.refresh)).lean()
  assert.ok(receipt)
  assert.ok(!JSON.stringify(receipt).includes(primary.refresh))
  advance(5000)
  assert.equal((await refresh(primary, flight)).status, 401)
  assert.equal((await call('me', { jar: rotated })).status, 401)
  assert.equal((await refresh(rotated, randomUUID())).status, 401)
  const siblingNext = await parseJar(await refresh(sibling, randomUUID()))
  const outsiderNext = await parseJar(await refresh(outsider, randomUUID()))

  assert.equal((await call('sessions/' + me.sessionId, {
    method: 'DELETE', jar: outsiderNext, csrf: outsiderNext.csrf,
  })).status, 204)
  const siblingMe = await (await call('me', { jar: siblingNext })).json()
  await repository.models.accounts.updateOne({ _id: first.id }, { $set: { verificationDeadline: now } }, { overwriteImmutable: true })
  // At its deadline an unverified account is over for every session, with no sweep in between.
  assert.equal((await call('me', { jar: siblingNext })).status, 401)
  assert.equal((await call('csrf', { jar: siblingNext })).status, 401)
  assert.equal((await refresh(siblingNext, randomUUID())).status, 401)
  assert.equal((await login('FirstScout')).status, 401)
  await repository.models.accounts.updateOne({ _id: first.id }, { $set: { emailVerifiedAt: now } })
  assert.equal((await call('logout', { method: 'POST', jar: siblingNext })).status, 403)
  const logout = await call('logout', { method: 'POST', jar: siblingNext, csrf: siblingNext.csrf })
  assert.equal(logout.status, 204)
  assert.ok(logout.headers.getSetCookie().every(value => value.endsWith('Max-Age=0')))
  assert.equal((await call('me', { jar: siblingNext })).status, 401)
  assert.ok(await repository.models.sessions.exists({ _id: siblingMe.sessionId, revokedAt: { $ne: null } }))

  const logoutAllOne = await parseJar(await login('FirstScout'))
  const logoutAllTwo = await parseJar(await login('FirstScout'))
  assert.equal((await call('logout-all', { method: 'POST', jar: logoutAllOne, csrf: logoutAllOne.csrf })).status, 204)
  assert.equal((await call('me', { jar: logoutAllTwo })).status, 401)
  const revokedViaList = await parseJar(await login('FirstScout'))
  const revoker = await parseJar(await login('FirstScout'))
  const target = await (await call('me', { jar: revokedViaList })).json()
  assert.equal((await call('sessions/' + target.sessionId, { method: 'DELETE', jar: outsiderNext, csrf: outsiderNext.csrf })).status, 204)
  assert.equal((await call('me', { jar: revokedViaList })).status, 200)
  assert.equal((await call('sessions/' + target.sessionId, { method: 'DELETE', jar: revoker, csrf: revoker.csrf })).status, 204)
  assert.equal((await call('me', { jar: revokedViaList })).status, 401)
  assert.equal(await suspendAccount(repository, second.id, clock), true)
  assert.equal((await call('me', { jar: outsiderNext })).status, 401)
  assert.equal((await refresh(outsiderNext, randomUUID())).status, 401)
  assert.equal((await login('SecondScout')).status, 401)

  const replayed = await parseJar(await login('FirstScout'))
  const replacement = await parseJar(await refresh(replayed, randomUUID()))
  assert.equal((await refresh(replayed, randomUUID())).status, 401)
  assert.equal((await call('me', { jar: replacement })).status, 401)
  assert.equal((await call('me', { jar: revoker })).status, 200)

  advance(refreshLifetime)
  assert.equal((await refresh(revoker, randomUUID())).status, 401)
  assert.ok(await repository.models.sessions.exists({ refreshHash: hashToken(revoker.refresh) }))
})
