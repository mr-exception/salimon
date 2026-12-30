const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { test } = require('node:test')
const { Controller, Get } = require('@nestjs/common')
const { NestFactory } = require('@nestjs/core')
const { AdminGuard } = require('../../dist/admin/access')
const { StaffAuthController } = require('../../dist/admin/auth-controller')
const { errorCategory } = require('../../dist/diagnostics')
const { hashNewPassword } = require('../../dist/auth/password')
const { totpCode, totpStep } = require('../../dist/admin/totp')
const { database } = require('../online/fixture.cjs')
const { adminCore, decode, origin, password, playerOrigin } = require('./fixture.cjs')

const minute = 60_000
const audit = async db => (await db.collection('admin_audit').find().sort({ at: 1 }).toArray()).map(({ action, outcome }) => `${action} ${outcome}`)

test('a member enrolls, signs in with both factors and signs out, and nothing secret is stored or answered', { timeout: 30_000 }, async t => {
  const core = await adminCore(t)
  const { page, code, secret, enrollment, recoveryCodes } = await core.member('Ada.L', 'operator')
  const me = await page.get('auth/me')
  assert.equal(me.status, 200)
  assert.deepEqual(Object.keys(me.body).sort(), ['csrf', 'endsAt', 'name', 'permissions', 'recoveryCodesLeft', 'role'])
  assert.deepEqual([me.body.name, me.body.role, me.body.recoveryCodesLeft], ['ada.l', 'operator', 10])
  assert.ok(me.body.permissions.includes('accounts.read-address') && !me.body.permissions.includes('audit.read'))
  assert.equal(me.headers.get('cache-control'), 'no-store')
  assert.match(me.headers.get('x-request-id'), /^[a-f0-9-]{36}$/)

  core.pass(minute)
  const again = core.browser()
  const first = await again.post('auth/login', { name: 'ADA.L', password })
  assert.equal(first.status, 200)
  assert.deepEqual(Object.keys(first.body), ['csrf'])
  assert.match(first.set, /^__Host-salimon-admin=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800$/)
  const passwordOnly = again.cookie
  assert.equal((await again.get('auth/me')).status, 401, 'The password alone opens nothing')
  assert.equal((await again.post('auth/logout')).status, 401)
  assert.equal((await again.post('auth/mfa', { code: code() })).status, 200)
  assert.notEqual(again.cookie, passwordOnly, 'The second factor brings a new token')
  assert.equal((await again.get('auth/me')).status, 200)
  assert.equal((await again.get('auth/me', { cookie: passwordOnly })).status, 401)
  assert.equal((await again.post('auth/logout')).status, 204)
  assert.equal(again.cookie, '')
  assert.equal((await page.get('auth/me')).status, 200, 'The other session goes on')

  const stored = JSON.stringify(await Promise.all(['admin_staff', 'admin_sessions', 'admin_audit', 'admin_limits'].map(name => core.db.collection(name).find().toArray())))
  for (const plain of [password, enrollment, page.cookie.split('=')[1], secret.toString('base64'), recoveryCodes[0], recoveryCodes[0].replaceAll('-', ''), '127.0.0.1', 'ADA']) assert.ok(!stored.includes(plain))
  assert.deepEqual(await audit(core.db), ['staff.add succeeded', 'auth.enroll succeeded', 'auth.password succeeded', 'auth.mfa succeeded', 'auth.sign-out succeeded'])
})

test('players and staff have nothing of each other', { timeout: 30_000 }, async t => {
  const core = await adminCore(t)
  const { page } = await core.member('ada', 'super-admin')
  await core.accounts.transaction(session => core.accounts.insertAccount({ username: 'Ada', email: 'ada@example.test', termsVersion: '1', privacyVersion: '1' }, session))
  await core.accounts.models.accounts.updateOne({}, { $set: { emailVerifiedAt: new Date(), passwordHash: await hashNewPassword(password, async () => 'A'.repeat(35) + ':0') } })
  const player = core.browser()
  const signedIn = await player.request('POST', '/auth/login', { identifier: 'Ada', password }, { origin: playerOrigin })
  assert.equal(signedIn.status, 200)
  const cookies = (await fetch(core.base + '/auth/login', { method: 'POST', headers: { origin: playerOrigin, 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'Ada', password }) }))
    .headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  assert.equal((await player.request('GET', '/auth/me', undefined, { cookie: cookies })).status, 200)

  assert.equal((await page.request('GET', '/auth/me')).status, 401, 'A staff session is no player')
  assert.equal((await player.get('auth/me', { cookie: cookies })).status, 401, 'A player session is no staff')
  const [access] = /access=([^;]+)/.exec(cookies).slice(1)
  assert.equal((await player.get('auth/me', { cookie: '__Host-salimon-admin=' + access })).status, 401)
  // One browser can hold both, and each side reads only its own.
  const both = cookies + '; ' + page.cookie
  assert.equal((await page.get('auth/me', { cookie: both })).body.role, 'super-admin')
  assert.equal((await page.request('GET', '/auth/me', undefined, { cookie: both })).body.username, 'Ada')
  // A second cookie of the same name is never a choice.
  assert.equal((await page.get('auth/me', { cookie: page.cookie + '; __Host-salimon-admin=x' })).status, 401)

  const allowed = async (path, from, method = 'GET') => (await fetch(core.base + path, { method, headers: { origin: from, 'access-control-request-method': 'POST' } })).headers.get('access-control-allow-origin')
  for (const method of ['GET', 'OPTIONS']) {
    assert.equal(await allowed('/admin/auth/me', origin, method), origin)
    assert.equal(await allowed('/auth/me', playerOrigin, method), playerOrigin)
    for (const path of ['/admin/auth/me', '/ADMIN/auth/me']) assert.equal(await allowed(path, playerOrigin, method), null)
    assert.equal(await allowed('/auth/me', origin, method), null)
  }
})

test('origin, CSRF token and form are checked at every step', { timeout: 30_000 }, async t => {
  const core = await adminCore(t)
  const { page, code } = await core.member('ada', 'viewer')
  assert.equal((await page.get('auth/me', { origin: playerOrigin })).status, 403)
  for (const headers of [{ origin: playerOrigin }, { origin: 'null' }, { 'x-csrf-token': '' }, { 'x-csrf-token': randomBytes(32).toString('base64url') }]) {
    assert.equal((await page.post('auth/logout', undefined, headers)).status, 403)
  }
  // Without an Origin, as from a program.
  assert.equal((await fetch(core.base + '/admin/auth/logout', { method: 'POST', headers: { cookie: page.cookie, 'x-csrf-token': page.csrf } })).status, 403)
  assert.equal((await page.get('auth/me')).status, 200)
  const other = core.browser()
  for (const body of [undefined, [], {}, { name: 'ada' }, { name: 'ada', password, role: 'super-admin' }, { name: { $ne: null }, password }, { name: 'ada', password: 'x'.repeat(257) }]) {
    assert.equal((await other.post('auth/login', body)).status, 400)
  }
  core.pass(minute)
  await other.post('auth/login', { name: 'ada', password })
  assert.equal((await other.post('auth/mfa', { code: code() }, { 'x-csrf-token': page.csrf })).status, 401)
  assert.equal((await other.post('auth/mfa', { code: code() }, { origin: playerOrigin })).status, 403)
  assert.equal((await other.post('auth/enroll/confirm', { code: code() })).status, 401, 'A step cannot stand for another')
  assert.equal((await other.post('auth/mfa', { code: code() })).status, 200)
})

test('each code works once, also for two requests at the same time', { timeout: 30_000 }, async t => {
  const core = await adminCore(t)
  const { code, recoveryCodes } = await core.member('ada', 'viewer')
  const signIn = async proof => {
    const page = core.browser()
    assert.equal((await page.post('auth/login', { name: 'ada', password })).status, 200)
    return () => page.post('auth/mfa', proof)
  }
  assert.equal((await (await signIn({ code: code() }))()).status, 401, 'The code of the enrollment is used')
  core.pass(16 * minute)
  const race = await Promise.all([signIn({ code: code() }), signIn({ code: code() })])
  assert.deepEqual((await Promise.all(race.map(send => send()))).map(({ status }) => status).sort(), [200, 401])
  assert.equal((await (await signIn({ code: code(-1) }))()).status, 401, 'An older code is over, too')

  core.pass(16 * minute)
  const spare = await Promise.all([signIn({ recoveryCode: recoveryCodes[0].toUpperCase() }), signIn({ recoveryCode: recoveryCodes[0].replaceAll('-', ' ') })])
  assert.deepEqual((await Promise.all(spare.map(send => send()))).map(({ status }) => status).sort(), [200, 401])
  assert.equal((await (await signIn({ recoveryCode: 'aaaa-aaaa-aaaa-aaaa' }))()).status, 401)
  assert.equal((await core.db.collection('admin_staff').findOne()).recoveryHashes.length, 9)
})

test('sessions end after 30 idle minutes, after 8 hours, and with every change of the member', { timeout: 30_000 }, async t => {
  const core = await adminCore(t)
  const { page, code } = await core.member('ada', 'operator')
  const alive = async (headers) => (await page.get('auth/me', headers)).status === 200
  const signIn = async () => {
    core.pass(minute)
    await page.post('auth/login', { name: 'ada', password })
    assert.equal((await page.post('auth/mfa', { code: code() })).status, 200)
  }
  for (let hours = 0; hours < 16; hours++) { core.pass(29 * minute); assert.ok(await alive()) }
  core.pass(17 * minute)
  assert.ok(!await alive(), 'Eight hours are the end, however busy')

  await signIn()
  core.pass(20 * minute)
  assert.ok(await alive({ 'x-background': '1' }))
  core.pass(11 * minute)
  assert.ok(!await alive(), 'What the page asks by itself does not count as work')

  await signIn()
  await core.members.setRole('ada', 'viewer')
  assert.ok(!await alive())
  await signIn()
  assert.equal((await page.get('auth/me')).body.role, 'viewer')
  await core.members.disable('ada')
  assert.ok(!await alive())
  assert.equal((await page.post('auth/login', { name: 'ada', password })).status, 401)
  await core.members.enable('ada')
  await signIn()
  const fresh = await core.members.reset('ada')
  assert.ok(!await alive())
  assert.equal((await page.post('auth/login', { name: 'ada', password })).status, 401)

  // Even without that, the record of the member decides at each request.
  assert.equal((await page.post('auth/enroll', { code: fresh, password })).status, 200)
  await core.db.collection('admin_staff').updateOne({}, { $set: { status: 'disabled' } })
  assert.equal((await page.post('auth/enroll/confirm', { code: '000000' })).status, 401)
})

test('an enrollment code works once, for 30 minutes, and only with an acceptable password', { timeout: 30_000 }, async t => {
  const core = await adminCore(t, { screenPassword: async () => { if (core.down) throw Error('down'); return 'A'.repeat(35) + ':0' } })
  const page = core.browser()
  const first = await core.members.add('bea', 'viewer')
  await assert.rejects(core.members.add('BEA', 'viewer'), /already/)
  assert.equal((await page.post('auth/enroll', { code: randomBytes(32).toString('base64url'), password })).status, 401)
  const short = await page.post('auth/enroll', { code: first, password: 'too short' })
  assert.deepEqual([short.status, short.body.message], [400, 'Password does not meet policy'])
  core.down = true
  const down = await page.post('auth/enroll', { code: first, password })
  assert.deepEqual([down.status, down.headers.get('retry-after')], [503, '5'])
  core.down = false
  core.pass(31 * minute)
  assert.equal((await page.post('auth/enroll', { code: first, password })).status, 401)
  const second = await core.members.reset('bea')
  assert.equal((await page.post('auth/login', { name: 'bea', password })).status, 401, 'Nobody signs in before the enrollment ends')

  // Two started enrollments: the first that is confirmed wins.
  const pages = [core.browser(), core.browser()]
  const secrets = []
  for (const one of pages) secrets.push((await one.post('auth/enroll', { code: second, password })).body.secret)
  assert.notEqual(secrets[0], secrets[1])
  const codes = secrets.map(text => totpCode(decode(text), totpStep(core.clock.now())))
  const outcomes = await Promise.all(pages.map((one, index) => one.post('auth/enroll/confirm', { code: codes[index] })))
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), [200, 401])
  assert.equal(new Set(outcomes.find(({ status }) => status === 200).body.recoveryCodes).size, 10)
  assert.equal((await page.post('auth/enroll', { code: second, password })).status, 401)
})

test('wrong attempts slow a member down, the same for a name that does not exist, and never lock it', { timeout: 40_000 }, async t => {
  const core = await adminCore(t)
  const { code } = await core.member('ada', 'viewer')
  core.pass(16 * minute)
  const bodies = []
  for (const name of ['ada', 'nobody']) {
    const answers = []
    for (let attempt = 0; attempt < 6; attempt++) answers.push(await core.browser().post('auth/login', { name, password: 'a wrong synthetic password' }))
    assert.deepEqual(answers.map(({ status }) => status), [401, 401, 401, 401, 401, 429], name)
    assert.ok(Number(answers.at(-1).headers.get('retry-after')) >= 1)
    bodies.push(answers[0].body)
  }
  assert.deepEqual(bodies[0], bodies[1])
  core.pass(2 * minute)
  const page = core.browser()
  assert.equal((await page.post('auth/login', { name: 'ada', password })).status, 200)
  core.pass(minute)
  assert.equal((await page.post('auth/mfa', { code: code() })).status, 200)
  // One address has 20 attempts in 15 minutes, whatever it names.
  const statuses = []
  for (let attempt = 0; attempt < 12; attempt++) statuses.push((await core.browser().post('auth/login', { name: 'member' + attempt, password: 'a wrong synthetic password' })).status)
  assert.equal(statuses.filter(status => status === 429).length, 6)
  core.pass(16 * minute)
  assert.equal((await core.browser().post('auth/login', { name: 'ada', password })).status, 200)
})

test('a route without a rule is refused, a missing permission is refused and recorded, and a lost database opens nothing', { timeout: 30_000 }, async t => {
  // Every route that Core has for staff names its rule.
  const methods = Object.getOwnPropertyNames(StaffAuthController.prototype).filter(name => name !== 'constructor' && Reflect.hasMetadata('path', StaffAuthController.prototype[name]))
  assert.ok(methods.length >= 6)
  for (const name of methods) assert.ok(Reflect.getMetadata('salimon:admin-access', StaffAuthController.prototype[name]), name)

  class Stray { open() { return 'open' } }
  Get('stray')(Stray.prototype, 'open', Object.getOwnPropertyDescriptor(Stray.prototype, 'open'))
  Controller('admin')(Stray)
  class Fixture {}
  const records = [], sessions = { authenticate: async () => ({ sessionId: 's', staffId: 'one', permissions: ['accounts.read'] }), validCsrf: () => true }
  const app = await NestFactory.create({ module: Fixture, controllers: [Stray] }, { logger: false })
  app.setGlobalPrefix('api/v1')
  app.useGlobalGuards(new AdminGuard(sessions, { record: async event => { records.push(event) } }, origin))
  await app.listen(0, '127.0.0.1')
  t.after(() => app.close())
  const url = `http://127.0.0.1:${app.getHttpServer().address().port}/api/v1/`
  for (const path of ['admin/stray', 'ADMIN/Stray', 'admin/stray/']) assert.equal((await fetch(url + path)).status, 403)
  Reflect.defineMetadata('salimon:admin-access', 'audit.read', Stray.prototype.open)
  assert.equal((await fetch(url + 'admin/stray')).status, 403)
  assert.deepEqual(records.map(({ action, outcome, staffId }) => [action, outcome, staffId]), [['audit.read', 'denied', 'one']])
  Reflect.defineMetadata('salimon:admin-access', 'accounts.read', Stray.prototype.open)
  assert.equal((await fetch(url + 'admin/stray')).status, 200)

  const core = await adminCore(t)
  const { page } = await core.member('ada', 'viewer')
  t.mock.method(core.repository.models.sessions, 'findOneAndUpdate', () => ({ lean: async () => { throw Error('lost') } }))
  const lost = await page.get('auth/me')
  assert.deepEqual([lost.status, lost.headers.get('retry-after'), JSON.stringify(lost.body).includes('lost')], [503, '5', false])
})

test('the indexes are added once, and Core without administration has no such route', { timeout: 30_000 }, async t => {
  const core = await adminCore(t)
  await core.repository.applyIndexes()
  await core.repository.verifyRuntimeSchema()
  await core.db.collection('admin_sessions').dropIndex('v1_staff_token_unique')
  await assert.rejects(core.repository.verifyRuntimeSchema(), { code: 'SCHEMA_OUTDATED' })
  const { createApp } = require('../../dist/app')
  const plain = await createApp(core.config, undefined, core.sessions)
  await plain.listen(0, '127.0.0.1')
  t.after(() => plain.close())
  for (const path of ['auth/me', 'auth/login']) {
    assert.equal((await fetch(`http://127.0.0.1:${plain.getHttpServer().address().port}/api/v1/admin/${path}`)).status, 404)
  }
})

test('the runtime starts administration only with its indexes, and serves it only over HTTPS and beside the players', { timeout: 40_000 }, async t => {
  const { createRuntimeApp } = require('../../dist/app')
  const { migrateAdmin } = require('../../dist/admin/migrate')
  const env = await database(t)
  const key = () => randomBytes(32).toString('base64')
  const settings = { ...env.env, ADMIN_ENABLED: 'true', ADMIN_ORIGIN: origin, ADMIN_ABUSE_KEY: key(), ADMIN_CSRF_KEY: key(), ADMIN_MFA_KEY: key() }
  await assert.rejects(createRuntimeApp(env.config, { ...settings, ADMIN_MFA_KEY: '' }), { variable: 'ADMIN_MFA_KEY' })
  await assert.rejects(createRuntimeApp(env.config, settings), error => errorCategory(error) === 'database_schema_outdated')
  await migrateAdmin(env.config, new AbortController().signal)
  const app = await createRuntimeApp(env.config, settings)
  await app.listen(0, '127.0.0.1')
  env.cleanups.push(() => app.close())
  const url = `http://127.0.0.1:${app.getHttpServer().address().port}/api/v1/admin/auth/me`
  const ask = headers => fetch(url, { headers: { origin, ...headers } })
  const plain = await ask({})
  assert.deepEqual([plain.status, plain.headers.get('cache-control')], [403, 'no-store'])
  const secure = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.7' }
  const answer = await ask(secure)
  assert.deepEqual([answer.status, answer.headers.get('access-control-allow-origin')], [401, origin])
})
