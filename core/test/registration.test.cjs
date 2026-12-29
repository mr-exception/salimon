const test = require('node:test')
const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { MongoClient } = require('mongodb')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { openAccountRepository } = require('../dist/accounts/repository')
const { accountEligibility } = require('../dist/accounts/lifecycle')
const { authAbuse } = require('../dist/auth/abuse')
const { turnstileValidator } = require('../dist/auth/turnstile')
const { verifyPassword } = require('../dist/auth/password')
const { createOutbox } = require('../dist/mail/outbox')
const { MockMailProvider } = require('../dist/mail/provider')
const { verificationMail, day } = require('../dist/registration/verification-mail')

test('local registration HTTP flow on isolated MongoDB', { timeout: 20000 }, async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_registration_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(mongodbUri)
  const config = loadConfig({ NODE_ENV: 'test', API_PUBLIC_URL: 'http://127.0.0.1:35611' })
  const origin = config.apiPublicUrl
  const created = new Date()
  let now = created
  const clock = { now: () => now }
  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase }, clock)
  const abuseKey = randomBytes(32)
  const outbox = createOutbox(repository.models, randomBytes(32), randomBytes(32), clock)
  const reminders = verificationMail(repository, outbox, origin, clock)
  const validateCaptcha = turnstileValidator(async token => ({
    success: token.startsWith('fixture-captcha-'), action: 'register', hostname: 'fixture.example.test', challenge_ts: now.toISOString(),
  }), authAbuse(repository.models, abuseKey, clock).claimCaptcha, 'fixture.example.test', clock)
  const options = {
    repository, outbox, abuseKey, clock, validateCaptcha, termsVersion: 'terms-1', privacyVersion: 'privacy-1',
    screenPassword: async () => 'A'.repeat(35) + ':0',
  }
  let app
  t.after(async () => {
    try {
      await app?.close()
      await repository.close()
      await client.db(mongodbDatabase).dropDatabase()
    } finally { await client.close() }
  })
  await repository.applyIndexes()
  await assert.rejects(createApp({ ...config, mode: 'production' }, options), /local Core/)
  await assert.rejects(createApp({ ...config, host: '0.0.0.0' }, options), /local Core/)
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  app = await createApp(config, options, { repository, clock, abuseKey, csrfKey: randomBytes(32), validateCaptcha: async () => true,
    keyring: { issuer: 'https://core.example.test', audience: 'fixture', activeKeyId: 'key', privateKey, publicKeys: new Map([['key', publicKey]]) } })
  await app.listen(0, '127.0.0.1')
  const base = await app.getUrl()
  async function post(route, body, status, jar) {
    const response = await fetch(base + '/api/v1/auth/' + route, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: config.clientPublicUrl,
        ...(jar && { cookie: jar.cookie, 'x-csrf-token': jar.csrf }) }, body: JSON.stringify(body),
    })
    assert.equal(response.status, status)
    return response.json()
  }
  async function signIn(identifier) {
    const response = await fetch(base + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: config.clientPublicUrl },
      body: JSON.stringify({ identifier, password: input.password }) })
    assert.equal(response.status, 200)
    return { cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '), csrf: (await response.json()).csrf }
  }
  const messages = []
  const mock = new MockMailProvider(async message => {
    if (message.text.includes('/verify-email#')) messages.push(message)
    return message.id
  })
  async function lastMail(total) {
    while (await outbox.deliverNext(mock)) {}
    assert.equal(messages.length, total)
    const message = messages.at(-1)
    const url = new URL(message.text.match(/https?:\/\/[^\s]+/)[0])
    assert.equal(url.origin, origin)
    assert.equal(url.pathname, '/api/v1/auth/verify-email')
    assert.equal(url.search, '')
    return { token: new URLSearchParams(url.hash.slice(1)).get('token'), to: message.to }
  }
  const input = {
    username: 'FixtureScout', email: 'SCOUT@EXAMPLE.TEST', password: 'synthetic password 123',
    termsVersion: 'terms-1', privacyVersion: 'privacy-1',
  }
  await post('register', { ...input, captcha: 'invalid-captcha' }, 400)
  await post('register', { ...input, termsVersion: 'old', captcha: 'fixture-captcha-0' }, 400)
  const replies = await Promise.all([1, 2].map(n => post('register', {
    ...input, email: n === 1 ? input.email : 'scout@example.test', captcha: 'fixture-captcha-' + n,
  }, 202)))
  assert.deepEqual(replies[0], replies[1])
  await post('register', { ...input, username: 'fixturescout', email: 'other@example.test', captcha: 'fixture-captcha-3' }, 202)
  await post('register', { ...input, username: 'DifferentScout', captcha: 'fixture-captcha-4' }, 202)
  const { accounts, reservations, outbox: jobs } = repository.models
  // A registration that finds the address taken also offers to free it. The provisional account tests follow that mail.
  const queued = () => jobs.countDocuments({ kind: { $ne: 'email-reclaim' } })
  assert.equal(await jobs.countDocuments({ kind: 'email-reclaim' }), 2)
  assert.equal(await accounts.countDocuments(), 1)
  assert.equal(await reservations.countDocuments(), 1)
  assert.equal(await queued(), 1)
  const account = await accounts.findOne().select('+passwordHash').lean()
  assert.ok(await verifyPassword(account.passwordHash, input.password))
  assert.equal(account.username, input.username)
  assert.equal(account.emailKey, 'scout@example.test')
  assert.equal(+account.verificationDeadline, +created + 7 * day)
  assert.deepEqual(accountEligibility(account, now), { accountAccess: true, gameplayAccess: true })
  const initial = await lastMail(1)
  const page = await fetch(base + '/api/v1/auth/verify-email')
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-security-policy'), /script-src 'sha256-/)
  assert.match(await page.text(), /<button type="button" disabled>Verify email<\/button>/)
  assert.equal((await accounts.findById(account._id)).emailVerifiedAt, undefined)

  now = new Date(+created + day)
  await post('verify-email', { token: initial.token }, 400, await signIn('FixtureScout'))
  const resend = { email: input.email }
  await post('resend-verification', resend, 202)
  await post('resend-verification', resend, 202)
  assert.equal(await queued(), 2)
  const interimEmail = 'interim@example.test'
  const secondAddress = 'first-correction@example.test'
  now = new Date(+now + 1)
  await post('correct-unverified-email', { ...resend, newEmail: secondAddress, password: input.password }, 202)
  assert.equal((await accounts.findById(account._id)).emailKey, secondAddress)
  assert.equal(await queued(), 3)
  const cooled = await post('resend-verification', { email: secondAddress }, 202)
  assert.equal(await queued(), 3)
  assert.equal((await lastMail(2)).to, secondAddress)

  for (let attempt = 1; attempt <= 4; attempt++) {
    now = new Date(+created + day + attempt * 60_000 + 1)
    await post('resend-verification', { email: secondAddress }, 202)
  }
  assert.equal(await queued(), 7)
  now = new Date(+created + day + 5 * 60_000 + 1)
  await post('correct-unverified-email', { email: secondAddress, newEmail: interimEmail, password: input.password }, 202)
  assert.equal((await accounts.findById(account._id)).emailKey, interimEmail)
  assert.equal(await queued(), 8)
  assert.deepEqual(await post('resend-verification', { email: interimEmail }, 202), cooled)
  assert.deepEqual(await post('resend-verification', { email: 'absent@example.test' }, 202), cooled)
  assert.equal(await queued(), 8)
  assert.equal((await lastMail(3)).to, interimEmail)

  now = new Date(+created + day + 60 * 60_000)
  await post('resend-verification', { email: interimEmail }, 202)
  assert.equal(await queued(), 9)
  assert.equal((await lastMail(4)).to, interimEmail)

  now = new Date(+created + 3 * day - 1)
  assert.equal(await reminders.queueDueReminder(), false)
  now = new Date(+created + 3 * day)
  assert.deepEqual((await Promise.all([reminders.queueDueReminder(), reminders.queueDueReminder()])).sort(), [false, true])
  assert.equal((await lastMail(5)).to, interimEmail)
  now = new Date(+created + 5 * day)
  const correction = { email: interimEmail, newEmail: 'FIXED@EXAMPLE.TEST', password: input.password }
  const denied = await post('correct-unverified-email', { ...correction, password: 'synthetic wrong password' }, 202)
  assert.deepEqual(await post('correct-unverified-email', { ...correction, email: 'absent@example.test' }, 202), denied)
  assert.equal((await accounts.findById(account._id)).emailKey, interimEmail)
  assert.deepEqual(await post('correct-unverified-email', correction, 202), denied)
  for (const [email, newEmail] of [['fixed@example.test', 'second@example.test'], ['second@example.test', 'third@example.test']]) {
    assert.deepEqual(await post('correct-unverified-email', { ...correction, email, newEmail }, 202), denied)
    assert.equal((await accounts.findById(account._id)).emailKey, newEmail)
  }
  const jobCount = await queued()
  assert.deepEqual(await post('correct-unverified-email', {
    ...correction, email: 'third@example.test', newEmail: 'fourth@example.test',
  }, 202), denied)
  assert.equal(await queued(), jobCount)
  assert.equal((await accounts.findById(account._id)).emailKey, 'third@example.test')
  assert.equal((await lastMail(6)).to, 'third@example.test')
  await post('register', {
    ...input, username: 'IndependentScout', email: 'independent@example.test', captcha: 'fixture-captcha-independent',
  }, 202)
  await post('correct-unverified-email', {
    ...correction, email: 'independent@example.test', newEmail: 'independent-fixed@example.test',
  }, 202)
  assert.equal((await accounts.findOne({ usernameKey: 'independentscout' })).emailKey, 'independent-fixed@example.test')
  assert.equal((await lastMail(7)).to, 'independent-fixed@example.test')

  now = new Date(+created + 6 * day)
  assert.equal(await reminders.queueDueReminder(), true)
  assert.equal(await reminders.queueDueReminder(), false)
  const daySix = await lastMail(8)
  const contenders = ['next-one@example.test', 'next-two@example.test']
  const outcomes = await Promise.all(contenders.map(newEmail => post('correct-unverified-email', {
    ...correction, email: 'third@example.test', newEmail,
  }, 202)))
  assert.deepEqual(outcomes, [denied, denied])
  assert.equal(await queued(), jobCount + 4)
  const corrected = await accounts.findById(account._id).lean()
  assert.ok(contenders.includes(corrected.emailKey))
  assert.equal(+corrected.verificationDeadline, +account.verificationDeadline)
  await post('verify-email', { token: daySix.token }, 401)
  const pilot = await signIn(corrected.emailKey)
  await post('verify-email', { token: daySix.token }, 400, pilot)
  const current = await lastMail(9)
  assert.equal(current.to, corrected.emailKey)
  await post('verify-email', { token: current.token }, 401)
  await post('verify-email', { token: current.token }, 403, { ...pilot, csrf: 'x'.repeat(43) })
  await post('verify-email', { token: current.token }, 400, await signIn('independent-fixed@example.test'))
  assert.deepEqual(await post('verify-email', { token: current.token }, 200, pilot), { accountAccess: true, gameplayAccess: true })
  await post('verify-email', { token: current.token }, 400, pilot)
  assert.equal(await reminders.queueDueReminder(), false)

  const enqueue = outbox.enqueue
  outbox.enqueue = async () => { throw new Error('synthetic storage failure') }
  try {
    const failure = await post('register', {
      ...input, username: 'RollbackScout', email: 'rollback@example.test', captcha: 'fixture-captcha-5',
    }, 503)
    assert.ok(!JSON.stringify(failure).includes('storage failure'))
  } finally { outbox.enqueue = enqueue }
  assert.equal(await accounts.countDocuments(), 2)
  assert.equal(await reservations.countDocuments(), 2)
  assert.equal(await repository.models.tokens.countDocuments({ purpose: 'verification' }), 2)

  const collections = await client.db(mongodbDatabase).listCollections({}, { nameOnly: true }).toArray()
  assert.deepEqual(collections.map(row => row.name).sort(), [
    'accounts', 'auth_events', 'auth_identities', 'auth_tokens', 'mail_outbox', 'mail_suppression', 'oidc_flows',
    'rate_limits', 'recovery_requests', 'refresh_receipts', 'sessions', 'username_reservations',
  ])
})
