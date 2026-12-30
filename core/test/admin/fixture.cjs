const { randomBytes, randomUUID, generateKeyPairSync } = require('node:crypto')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')
const { staffMembers } = require('../../dist/admin/members')
const { adminRepository } = require('../../dist/admin/repository')
const { totpCode, totpStep } = require('../../dist/admin/totp')
const { createApp } = require('../../dist/app')
const { openAccountRepository } = require('../../dist/accounts/repository')
const { loadConfig } = require('../../dist/config')

const origin = 'https://backoffice.example.test', playerOrigin = 'http://localhost:5173'
const password = 'synthetic staff password'
const decode = text => {
  const bits = [...text].map(letter => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('')
  return Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)))
}

/** Also runs behind the browser tests of `backoffice/`.
 * A Core with administration and player accounts on an own database, with a clock that can be moved. */
async function adminCore(t, { origin: site = origin, port = 0, screenPassword = async () => 'A'.repeat(35) + ':0', live, catalog, health, commands = false } = {}) {
  const mongodbUri = localAuthMongoUri(), mongodbDatabase = 'salimon_admin_test_' + randomUUID().replaceAll('-', '')
  let ahead = 0
  const clock = { now: () => new Date(Date.now() + ahead) }
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 1000 })
  await requireLocalReplicaPrimary(client)
  const accounts = await openAccountRepository({ mongodbUri, mongodbDatabase }, clock)
  const repository = adminRepository(accounts)
  let app
  t.after(async () => {
    await app?.close()
    await accounts.close()
    await client.db(mongodbDatabase).dropDatabase()
    await client.close()
  })
  await accounts.applyIndexes()
  await repository.applyIndexes()
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  const config = loadConfig({ NODE_ENV: 'test', CLIENT_PUBLIC_URL: playerOrigin, MONGODB_URI: mongodbUri, MONGODB_DATABASE: mongodbDatabase })
  const sessions = { repository: accounts, clock, abuseKey: randomBytes(32), csrfKey: randomBytes(32), validateCaptcha: async () => true,
    keyring: { issuer: config.apiPublicUrl, audience: playerOrigin, activeKeyId: 'one', privateKey, publicKeys: new Map([['one', publicKey]]) } }
  app = await createApp(config, undefined, sessions, undefined, undefined, undefined, undefined, { accounts, repository, clock, screenPassword, live, catalog, ...(health && { health }),
    config: { origin: site, abuseKey: randomBytes(32), csrfKey: randomBytes(32), mfaKey: randomBytes(32), commands } })
  await app.listen(port, '127.0.0.1')
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}/api/v1`
  const members = staffMembers(repository, clock)

  /** A browser of a member: it keeps the cookie and the CSRF token. */
  function browser(defaults = {}) {
    const self = {
      cookie: '', csrf: '',
      async request(method, path, body, headers = {}) {
        const response = await fetch(base + path, { method, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body), headers: {
          ...(method !== 'GET' && { origin, 'x-csrf-token': self.csrf }), ...(body !== undefined && { 'content-type': 'application/json' }), ...(self.cookie && { cookie: self.cookie }), ...defaults, ...headers } })
        const text = await response.text()
        const [set] = response.headers.getSetCookie()
        if (set) self.cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0]
        const json = text ? JSON.parse(text) : undefined
        if (json?.csrf) self.csrf = json.csrf
        return { status: response.status, headers: response.headers, body: json, set }
      },
      get: (path, headers) => self.request('GET', '/admin/' + path, undefined, headers),
      post: (path, body, headers) => self.request('POST', '/admin/' + path, body, headers),
    }
    return self
  }

  /** Adds a member, enrolls and returns the signed-in browser with everything that a test needs to sign in again. */
  async function member(name, role) {
    const enrollment = await members.add(name, role)
    const page = browser()
    const started = await page.post('auth/enroll', { code: enrollment, password })
    if (started.status !== 200) throw Error('Enrollment failed: ' + started.status)
    const secret = decode(started.body.secret)
    const code = (steps = 0) => totpCode(secret, totpStep(clock.now()) + steps)
    const confirmed = await page.post('auth/enroll/confirm', { code: code() })
    if (confirmed.status !== 200) throw Error('Confirmation failed: ' + confirmed.status)
    return { page, code, secret, enrollment, recoveryCodes: confirmed.body.recoveryCodes, name }
  }
  return { app, base, accounts, repository, members, browser, member, clock, db: client.db(mongodbDatabase), sessions, config, pass: ms => { ahead += ms } }
}

module.exports = { adminCore, decode, origin, playerOrigin, password }
