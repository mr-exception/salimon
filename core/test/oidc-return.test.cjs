const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const jwt = require('jsonwebtoken')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('./local-auth-mongo.cjs')
const { createApp } = require('../dist/app')
const { loadConfig } = require('../dist/config')
const { openAccountRepository } = require('../dist/accounts/repository')
const { createOutbox } = require('../dist/mail/outbox')

const origin = 'https://client.example.test'
const previewOrigin = 'https://preview.example.test'
const gamePath = '/auth/google/return'
const previewPath = '/account-preview/google/return'
const ticketName = '__Host-salimon-oidc-ticket'
const accessName = '__Host-salimon-access'

/** Core with a synthetic provider, and a browser that keeps its cookies. */
async function fixture(t) {
  const mongodbUri = localAuthMongoUri()
  const mongodbDatabase = 'salimon_return_' + randomUUID().replaceAll('-', '')
  const time = { now: new Date() }
  const clock = { now: () => time.now }
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 1000 })
  const apps = []
  let repository
  t.after(async () => {
    try {
      await Promise.all(apps.map(app => app.close()))
      if (repository) {
        await repository.close()
        await client.db(mongodbDatabase).dropDatabase()
      }
    } finally { await client.close() }
  })
  await requireLocalReplicaPrimary(client)
  repository = await openAccountRepository({ mongodbUri, mongodbDatabase }, clock)
  await repository.applyIndexes()
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const config = loadConfig({
    NODE_ENV: 'test', CLIENT_PUBLIC_URL: origin, CORS_ALLOWED_ORIGINS: `${origin},${previewOrigin}`,
    API_PUBLIC_URL: 'http://127.0.0.1:35059', MONGODB_URI: mongodbUri, MONGODB_DATABASE: mongodbDatabase,
  })
  const codes = new Map()
  const provider = {
    issuer: 'https://mock-oidc.example.test', clientId: 'fixture-client',
    authorizationEndpoint: 'https://mock-oidc.example.test/authorize',
    trustsEmail: address => address.endsWith('@verified.example.test'),
    signingKey: async () => createPublicKey(publicKey),
    exchange: async ({ code, verifier }) => {
      const prepared = codes.get(code)
      if (!prepared) throw new Error('Unknown fixture code')
      assert.equal(createHash('sha256').update(verifier).digest('base64url'), prepared.challenge)
      codes.delete(code)
      return prepared.token
    },
  }
  const sessionOptions = {
    repository, clock, abuseKey: randomBytes(32), csrfKey: randomBytes(32),
    keyring: { issuer: config.apiPublicUrl, audience: 'local', activeKeyId: 'fixture',
      privateKey, publicKeys: new Map([['fixture', publicKey]]) },
    validateCaptcha: async token => token === 'fixture-captcha',
  }
  const oidcOptions = {
    provider, repository, clock, callbackUrl: config.apiPublicUrl + '/api/v1/auth/google/callback',
    flowKey: randomBytes(32), outbox: createOutbox(repository.models, randomBytes(32), randomBytes(32), clock),
    termsVersion: 't1', privacyVersion: 'p1',
  }
  async function core(overrides = {}) {
    const app = await createApp({ ...config, ...overrides }, undefined, sessionOptions, oidcOptions)
    apps.push(app)
    await app.listen(0, '127.0.0.1')
    return (await app.getUrl()) + '/api/v1/auth/'
  }
  const base = await core()

  function browser() {
    const jar = new Map()
    async function call(path, { method = 'GET', body, from = origin, target = base, csrf } = {}) {
      const response = await fetch(target + path, { method, redirect: 'manual', headers: {
        ...(from ? { origin: from } : {}), cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
        ...(body ? { 'content-type': 'application/json' } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}),
      }, body: body && JSON.stringify(body) })
      for (const line of response.headers.getSetCookie()) {
        assert.match(line, /; Secure/)
        assert.match(line, /; HttpOnly/)
        const [pair] = line.split(';'), at = pair.indexOf('=')
        if (/Max-Age=0$/.test(line)) jar.delete(pair.slice(0, at))
        else jar.set(pair.slice(0, at), pair.slice(at + 1))
      }
      return response
    }
    async function start(body = { returnTo: 'game' }, options = {}) {
      const response = await call('google', { method: 'POST', body: { captcha: 'fixture-captcha', ...body }, ...options })
      assert.equal(response.status, 200)
      return new URL((await response.json()).authorizationUrl).searchParams
    }
    /** What the provider sends the browser back with. */
    function approve(params, subject, email, extra = {}) {
      const code = randomUUID(), issued = Math.floor(+time.now / 1000)
      codes.set(code, { challenge: params.get('code_challenge'), token: jwt.sign({
        iss: provider.issuer, aud: provider.clientId, sub: subject, email, email_verified: true,
        iat: issued, exp: issued + 60, nonce: params.get('nonce'), ...extra,
      }, privateKey, { algorithm: 'RS256', keyid: 'fixture' }) })
      return { state: params.get('state'), code }
    }
    // Google's redirect is a navigation and has no Origin.
    const back = (query, options) => call('google/callback?' + new URLSearchParams(query), { from: '', ...options })
    const pending = async () => (await call('google/pending')).json()
    return { jar, call, start, approve, back, pending }
  }
  return { base, core, time, repository, browser }
}

async function lands(response, hint, { at = origin, path = gamePath } = {}) {
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), `${at}${path}?google=${hint}`)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(await response.text(), '')
}

const consent = username => ({ method: 'POST', body: { username, termsVersion: 't1', privacyVersion: 'p1' } })

test('a browser sign-in returns to the client in the same tab', { timeout: 20000 }, async t => {
  const { repository, browser, time } = await fixture(t)
  const { accounts, oidcFlows, sessions } = repository.models

  const pilot = browser()
  assert.deepEqual(await pilot.pending(), { pending: false })
  await lands(await pilot.back(pilot.approve(await pilot.start(), 'first', 'first@verified.example.test')), 'registration')
  assert.ok(pilot.jar.has(ticketName))
  assert.ok(!pilot.jar.has(accessName))
  assert.equal(await accounts.countDocuments(), 0)

  // Reading the status uses nothing up, says nothing about the identity and needs both cookies.
  for (let i = 0; i < 2; i++) assert.deepEqual(await pilot.pending(), { pending: true })
  assert.equal((await pilot.call('google/pending', { from: 'https://outside.example.test' })).status, 403)
  const thief = browser()
  thief.jar.set(ticketName, pilot.jar.get(ticketName))
  assert.deepEqual(await thief.pending(), { pending: false })
  assert.equal((await thief.call('complete-registration', consent('Thief'))).status, 400)
  assert.equal((await pilot.call('complete-registration', consent('FirstPilot'))).status, 201)
  assert.deepEqual(await pilot.pending(), { pending: false })
  assert.ok(!pilot.jar.has(ticketName))

  const known = browser()
  await lands(await known.back(known.approve(await known.start({ returnTo: 'account-preview' }, { from: previewOrigin }),
    'first', 'first@verified.example.test')), 'signed-in', { at: previewOrigin, path: previewPath })
  assert.equal((await (await known.call('me')).json()).username, 'FirstPilot')
  assert.equal(await sessions.countDocuments(), 2)

  // An unfinished registration ends when the same browser starts again or signs in.
  const second = browser()
  await second.back(second.approve(await second.start(), 'second', 'second@verified.example.test'))
  assert.deepEqual(await second.pending(), { pending: true })
  const again = await second.start()
  assert.deepEqual(await second.pending(), { pending: false })
  await lands(await second.back(second.approve(again, 'first', 'first@verified.example.test')), 'signed-in')

  const late = browser()
  await late.back(late.approve(await late.start(), 'late', 'late@verified.example.test'))
  time.now = new Date(+time.now + 15 * 60_000)
  assert.deepEqual(await late.pending(), { pending: false })
  assert.equal(await accounts.countDocuments(), 1)
  assert.ok(!(await oidcFlows.find().lean()).some(row => row.returnOrigin === undefined && row.kind === 'login'))
})

test('a refused or forged return signs nobody in and leaks nothing', { timeout: 20000 }, async t => {
  const { repository, browser, time, core } = await fixture(t)
  const { accounts, sessions, oidcFlows } = repository.models
  const written = []
  t.mock.method(process.stderr, 'write', text => { written.push(String(text)); return true })
  const secrets = []
  const remember = query => { secrets.push(query.state, query.code); return query }
  const nobody = pilot => {
    assert.ok(!pilot.jar.has(accessName))
    assert.ok(!pilot.jar.has(ticketName))
  }

  const canceled = browser()
  const denied = await canceled.start()
  await lands(await canceled.back({ state: denied.get('state'), error: 'access_denied', error_description: 'private' }), 'canceled')
  await lands(await canceled.back(remember(canceled.approve(denied, 'late', 'late@verified.example.test'))), 'failed')
  nobody(canceled)

  const replayed = browser()
  const query = remember(replayed.approve(await replayed.start(), 'replay', 'replay@verified.example.test'))
  const race = await Promise.all([replayed.back(query), replayed.back(query)])
  assert.deepEqual(race.map(response => new URL(response.headers.get('location')).search).sort(), ['?google=failed', '?google=registration'])

  // Another browser can neither use a state nor end it.
  const owner = browser(), other = browser()
  await other.start()
  const params = await owner.start()
  await lands(await other.back({ state: params.get('state'), error: 'access_denied' }), 'canceled')
  await lands(await other.back(remember(other.approve(params, 'stolen', 'stolen@verified.example.test'))), 'failed')
  nobody(other)
  await lands(await browser().back({ state: params.get('state'), code: 'x' }), 'failed')
  await lands(await owner.back(remember(owner.approve(params, 'owner', 'owner@verified.example.test'))), 'registration')

  // The mark is part of the state, so a changed one matches nothing.
  const marked = browser()
  const state = (await marked.start()).get('state')
  await lands(await marked.back({ state: state.replace(/g$/, 'p'), code: 'x' }), 'failed', { path: previewPath })
  assert.equal((await marked.back({ state: state.slice(0, -2), code: 'x' })).status, 400)
  assert.equal((await marked.back({ state: state.slice(0, -1) + 'x', code: 'x' })).status, 400)
  await lands(await marked.back({ state }), 'failed')

  // A provider that fails or lies.
  for (const claims of [{ nonce: 'wrong' }, { aud: 'wrong' }, { email: undefined }]) {
    const liar = browser()
    await lands(await liar.back(remember(liar.approve(await liar.start(), 'liar', 'liar@verified.example.test', claims))), 'failed')
    nobody(liar)
  }
  const unknown = browser()
  await lands(await unknown.back({ state: (await unknown.start()).get('state'), code: 'unknown-code' }), 'failed')

  // A request chooses a screen by name and nothing else.
  for (const returnTo of ['https://evil.example.test', '//evil.example.test', '/elsewhere', 'toString', '', null, ['game'], { game: 1 }]) {
    assert.equal((await browser().call('google', { method: 'POST', body: { returnTo } })).status, 400)
  }
  assert.equal((await browser().call('google', { method: 'POST', from: 'https://evil.example.test', body: { returnTo: 'game' } })).status, 403)
  const tempted = browser()
  const plain = await tempted.start({ returnTo: 'game', redirectUri: 'https://evil.example.test', returnOrigin: 'https://evil.example.test' })
  await lands(await tempted.back({ ...remember(tempted.approve(plain, 'tempted', 'tempted@verified.example.test')),
    google: 'signed-in', returnTo: 'https://evil.example.test' }), 'registration')

  // An origin that is no longer trusted falls back to the client.
  const moved = browser()
  const before = await moved.start({ returnTo: 'account-preview' }, { from: previewOrigin })
  const narrowed = await core({ corsOrigins: [origin] })
  await lands(await moved.back(remember(moved.approve(before, 'moved', 'moved@verified.example.test')), { target: narrowed }),
    'registration', { path: previewPath })

  const slow = browser()
  const expiring = remember(slow.approve(await slow.start({ returnTo: 'account-preview' }, { from: previewOrigin }),
    'slow', 'slow@verified.example.test'))
  time.now = new Date(+time.now + 10 * 60_000)
  await lands(await slow.back(expiring), 'failed', { at: previewOrigin, path: previewPath })
  nobody(slow)

  // Clients that read JSON keep their answers.
  const legacy = browser()
  const old = await legacy.start({})
  assert.match(old.get('state'), /^[\w-]{43}$/)
  const answered = await legacy.back(remember(legacy.approve(old, 'legacy', 'legacy@verified.example.test')))
  assert.equal(answered.status, 200)
  assert.deepEqual(await answered.json(), { outcome: 'registration' })
  assert.equal((await legacy.back({ state: old.get('state'), error: 'access_denied' })).status, 400)

  assert.equal(await accounts.countDocuments(), 0)
  assert.equal(await sessions.countDocuments(), 0)
  assert.ok(written.some(line => line.includes('core.google_return_failed')))
  for (const secret of [...secrets, 'example.test', 'unknown-code', 'private']) {
    assert.ok(!written.some(line => line.includes(secret)), 'a log record holds private data')
  }
  assert.ok(!JSON.stringify(await oidcFlows.find().lean()).includes(secrets[0]))
})

test('a completed Google registration is signed in at once', { timeout: 20000 }, async t => {
  const { repository, browser, time } = await fixture(t)
  const { accounts, identities, sessions, outbox, limits, oidcFlows } = repository.models
  const arrive = async (subject, email, extra) => {
    const pilot = browser()
    await lands(await pilot.back(pilot.approve(await pilot.start(), subject, email, extra)), 'registration')
    // Attempts of this test share one address, and their limit has its own test.
    await limits.deleteMany({})
    return pilot
  }
  const counts = async () => Promise.all([accounts, identities, sessions].map(model => model.countDocuments()))

  const trusted = await arrive('trusted', 'trusted@verified.example.test')
  const ticket = trusted.jar.get(ticketName)
  // What a player can correct leaves the ticket in place.
  for (const wrong of [consent('x'), { ...consent('Trusted'), body: { ...consent('Trusted').body, termsVersion: 't0' } },
    { ...consent('Trusted'), body: { ...consent('Trusted').body, privacyVersion: '' } }]) {
    assert.equal((await trusted.call('complete-registration', wrong)).status, 400)
    assert.deepEqual(await trusted.pending(), { pending: true })
  }
  assert.equal((await trusted.call('complete-registration', { ...consent('Trusted'), from: 'https://outside.example.test' })).status, 403)
  assert.deepEqual(await counts(), [0, 0, 0])
  const created = await trusted.call('complete-registration', consent('Trusted'))
  assert.equal(created.status, 201)
  assert.deepEqual(await created.json(), { outcome: 'registered' })
  const cookies = created.headers.getSetCookie()
  assert.equal(cookies.length, 3)
  assert.equal(cookies.filter(line => /; SameSite=Strict/.test(line)).length, 2)
  const me = await (await trusted.call('me')).json()
  assert.equal(me.username, 'Trusted')
  assert.equal(me.emailVerified, true)
  assert.equal(me.gameplayAccess, true)
  const identity = await identities.findOne({ subject: 'trusted' })
  assert.equal(identity.accountId, me.accountId)
  assert.equal((await sessions.findOne({ accountId: me.accountId })).identityId, identity.id)
  await limits.deleteMany({})
  trusted.jar.set(ticketName, ticket)
  assert.equal((await trusted.call('complete-registration', consent('Replayed'))).status, 400)
  assert.deepEqual(await counts(), [1, 1, 1])
  assert.equal((await trusted.call('logout', { method: 'POST', csrf: me.csrf })).status, 204)
  assert.equal((await trusted.call('me')).status, 401)

  // An address that the provider does not vouch for keeps the grace period and gets the verification mail.
  const unproven = await arrive('unproven', 'unproven@example.test')
  assert.equal((await unproven.call('complete-registration', consent('Unproven'))).status, 201)
  const grace = await (await unproven.call('me')).json()
  assert.equal(grace.emailVerified, false)
  assert.equal(grace.gameplayAccess, true)
  assert.equal(await outbox.countDocuments({ kind: 'verification', accountId: grace.accountId }), 1)

  // Neither a taken name nor a taken address opens the account that holds it.
  const before = await counts()
  const named = await arrive('named', 'named@verified.example.test')
  assert.equal((await named.call('complete-registration', consent('tRuStEd'))).status, 400)
  assert.equal((await named.call('me')).status, 401)
  const matching = await arrive('matching', 'trusted@verified.example.test')
  assert.equal((await matching.call('complete-registration', consent('Matching'))).status, 400)
  assert.equal((await matching.call('me')).status, 401)
  assert.equal(await identities.countDocuments({ subject: 'matching' }), 0)
  assert.deepEqual(await counts(), before)
  assert.equal((await named.call('complete-registration', consent('Named'))).status, 201)
  assert.equal((await (await named.call('me')).json()).username, 'Named')

  // Two submissions, or two browsers with one identity, make one account and one session.
  const twice = await arrive('twice', 'twice@verified.example.test')
  const answers = await Promise.all(['Twice', 'Twice'].map(name => twice.call('complete-registration', consent(name))))
  assert.deepEqual(answers.map(answer => answer.status).sort(), [201, 400])
  const left = await arrive('shared', 'shared@verified.example.test'), right = await arrive('shared', 'other@verified.example.test')
  const both = await Promise.all([left.call('complete-registration', consent('Left')), right.call('complete-registration', consent('Right'))])
  assert.deepEqual(both.map(answer => answer.status).sort(), [201, 400])
  for (const subject of ['twice', 'shared']) {
    const { accountId } = await identities.findOne({ subject })
    assert.equal(await identities.countDocuments({ subject }), 1)
    assert.equal(await sessions.countDocuments({ accountId }), 1)
  }
  assert.equal(await accounts.countDocuments(), await identities.countDocuments())

  // Without a session there is no account either, and the same ticket works afterwards.
  const unlucky = await arrive('unlucky', 'unlucky@verified.example.test')
  const steady = await counts()
  t.mock.method(sessions, 'create', async () => { throw new Error('synthetic session failure') }, { times: 1 })
  assert.equal((await unlucky.call('complete-registration', consent('Unlucky'))).status, 400)
  assert.deepEqual(await counts(), steady)
  assert.deepEqual(await unlucky.pending(), { pending: true })
  assert.equal((await unlucky.call('complete-registration', consent('Unlucky'))).status, 201)

  const late = await arrive('late', 'late@verified.example.test')
  time.now = new Date(+time.now + 15 * 60_000)
  assert.equal((await late.call('complete-registration', consent('Late'))).status, 400)
  assert.ok(!late.jar.has(accessName))
  assert.equal(await accounts.countDocuments({ usernameKey: 'late' }), 0)
  assert.equal(await oidcFlows.countDocuments({ subject: 'late' }), 1)
})
