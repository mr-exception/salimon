const assert = require('node:assert/strict')
const { randomBytes, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { migrateAdmin } = require('../../dist/admin/migrate')
const { hashToken } = require('../../dist/auth/tokens')
const { accountSessions } = require('../../dist/sessions/service')
const { newCharacter } = require('../online/cargo-fixture.cjs')
const { online } = require('../online/fixture.cjs')
const { adminCore, origin } = require('./fixture.cjs')

const day = 86_400_000, minute = 60_000
const input = (values = {}) => ({ operationId: randomUUID(), reason: 'Reported by three players', ...values })
const outcomeOf = ({ status, body }) => [status, body?.outcome]

async function player(core, name, values = {}) {
  const _id = randomUUID(), now = core.clock.now()
  await core.db.collection('accounts').insertOne({ _id, username: name, usernameKey: name.toLowerCase(), emailKey: name.toLowerCase() + '@example.test', createdAt: now, verificationDeadline: new Date(+now + 7 * day),
    emailVerifiedAt: now, termsVersion: '1', privacyVersion: '1', status: 'active', sessionRevision: 0, ...values })
  const signIn = async () => {
    const identityId = randomUUID()
    await core.db.collection('auth_identities').insertOne({ _id: identityId, accountId: _id, issuer: 'https://accounts.google.com', subject: identityId, createdAt: now })
    return core.players.issueFederated(_id, identityId)
  }
  return { id: _id, signIn, status: async () => (await core.db.collection('accounts').findOne({ _id })).status }
}
async function commandCore(t, options) {
  const core = await adminCore(t, { commands: true, ...options })
  core.players = await accountSessions(core.sessions)
  core.events = filter => core.db.collection('admin_audit').find(filter).sort({ at: 1 }).toArray()
  return core
}

test('without the second switch there is no command, for no role', { timeout: 30_000 }, async t => {
  const core = await commandCore(t, { commands: false }), { page } = await core.member('ada', 'super-admin'), { id, status } = await player(core, 'Morgan')
  const { permissions } = (await page.get('auth/me')).body
  assert.ok(permissions.includes('audit.read') && !permissions.some(one => /suspend|activate|revoke|manage/.test(one)))
  for (const path of [`accounts/${id}/suspend`, `accounts/${id}/reactivate`, `accounts/${id}/sessions/revoke`, `accounts/${id}/sessions/${id}/revoke`, `staff/${id}/role`, `staff/${id}/disable`, `staff/${id}/enable`]) {
    assert.equal((await page.post(path, input())).status, 404, path)
  }
  assert.equal((await page.get('staff')).status, 404)
  assert.equal(await status(), 'active')
})

test('operators suspend, reactivate and revoke, once for each operation, and every outcome is recorded', { timeout: 40_000 }, async t => {
  const core = await commandCore(t), { page } = await core.member('ada', 'operator'), morgan = await player(core, 'Morgan')
  const suspend = `accounts/${morgan.id}/suspend`, first = await morgan.signIn(), second = await morgan.signIn(), once = input()
  assert.ok(await core.players.context(first.access))

  // Two at the same time and one later are one operation.
  const answers = [...await Promise.all([page.post(suspend, once), page.post(suspend, once)]), await page.post(suspend, once)]
  for (const answer of answers) assert.deepEqual([answer.status, answer.body], [200, { outcome: 'succeeded', at: answers[0].body.at }])
  assert.equal(await morgan.status(), 'suspended')
  for (const { access } of [first, second]) assert.equal(await core.players.context(access), null)
  assert.equal(await morgan.signIn(), null)
  // The name of an operation cannot be used for another one.
  assert.equal((await page.post(`accounts/${morgan.id}/reactivate`, once)).status, 409)
  assert.equal(await morgan.status(), 'suspended')
  // There is nothing to suspend any more, nor in an account that does not exist.
  assert.deepEqual(outcomeOf(await page.post(suspend, input())), [200, 'failed'])
  assert.deepEqual(outcomeOf(await page.post(`accounts/${randomUUID()}/suspend`, input())), [200, 'failed'])

  assert.deepEqual(outcomeOf(await page.post(`accounts/${morgan.id}/reactivate`, input({ reason: 'It was a mistake' }))), [200, 'succeeded'])
  assert.equal(await core.players.context(first.access), null, 'An old session does not come back')
  const [third, fourth] = [await morgan.signIn(), await morgan.signIn()]
  const { items } = (await page.get(`accounts/${morgan.id}/sessions`)).body, open = items.filter(({ revokedAt }) => !revokedAt)
  assert.equal(open.length, 2)
  const one = `accounts/${morgan.id}/sessions/${open[0].id}/revoke`
  assert.deepEqual(outcomeOf(await page.post(`accounts/${randomUUID()}/sessions/${open[0].id}/revoke`, input())), [200, 'failed'], 'A session belongs to its account')
  assert.deepEqual(outcomeOf(await page.post(one, input())), [200, 'succeeded'])
  assert.deepEqual(outcomeOf(await page.post(one, input())), [200, 'failed'])
  const left = async () => (await Promise.all([third, fourth].map(({ access }) => core.players.context(access)))).filter(Boolean).length
  assert.equal(await left(), 1)
  assert.deepEqual(outcomeOf(await page.post(`accounts/${morgan.id}/sessions/revoke`, input())), [200, 'succeeded'])
  assert.equal(await left(), 0)
  assert.equal(await morgan.status(), 'active')

  // Without its record the change does not happen, and the same request can be sent again.
  const again = input()
  await core.db.command({ collMod: 'admin_audit', validator: { reason: 'never' } })
  assert.equal((await page.post(suspend, again)).status, 503)
  assert.equal(await morgan.status(), 'active')
  await core.db.command({ collMod: 'admin_audit', validator: {} })
  assert.deepEqual(outcomeOf(await page.post(suspend, again)), [200, 'succeeded'])
  assert.deepEqual(outcomeOf(await page.post(`accounts/${morgan.id}/reactivate`, input())), [200, 'succeeded'])

  // An account that would end at once stays as it is.
  const late = await player(core, 'Late', { emailVerifiedAt: null, status: 'suspended', verificationDeadline: new Date(+core.clock.now() - 1000) })
  assert.deepEqual(outcomeOf(await page.post(`accounts/${late.id}/reactivate`, input())), [200, 'failed'])
  assert.equal(await late.status(), 'suspended')
  const gone = await player(core, 'Gone', { status: 'deleted', deletionDeadline: new Date(+core.clock.now() + day) })
  for (const action of ['suspend', 'reactivate']) assert.deepEqual(outcomeOf(await page.post(`accounts/${gone.id}/${action}`, input())), [200, 'failed'])
  assert.equal(await gone.status(), 'deleted')

  const events = await core.events({ operationId: { $exists: true } })
  assert.deepEqual(events.map(({ action, outcome }) => action + ' ' + outcome), ['accounts.suspend succeeded', 'accounts.suspend failed', 'accounts.suspend failed', 'accounts.reactivate succeeded',
    'sessions.revoke failed', 'sessions.revoke succeeded', 'sessions.revoke failed', 'sessions.revoke-all succeeded', 'accounts.suspend succeeded', 'accounts.reactivate succeeded', 'accounts.reactivate failed', 'accounts.suspend failed', 'accounts.reactivate failed'])
  assert.deepEqual([events[0].operationId, events[0].reason, events[0].targetKind, events[0].targetId], [once.operationId, once.reason, 'account', morgan.id])
  assert.ok(events[0].staffId && events[0].requestId)
})

test('a command needs its permission, the token of the page, a reason and a fresh second factor', { timeout: 40_000 }, async t => {
  const core = await commandCore(t), viewer = await core.member('vera', 'viewer'), { page, code } = await core.member('otto', 'operator'), { id, status } = await player(core, 'Morgan'), path = `accounts/${id}/suspend`
  const staffId = (await core.db.collection('admin_staff').findOne({ name: 'vera' }))._id
  for (const denied of [path, `accounts/${id}/reactivate`, `accounts/${id}/sessions/revoke`, `staff/${staffId}/enable`]) assert.equal((await viewer.page.post(denied, input({ role: 'super-admin' }))).status, 403, denied)
  for (const denied of [`staff/${staffId}/role`, `staff/${staffId}/disable`]) assert.equal((await page.post(denied, input({ role: 'super-admin' }))).status, 403, denied)
  assert.equal((await page.get('staff')).status, 403)
  assert.deepEqual((await core.events({ outcome: 'denied' })).map(({ action }) => action), ['accounts.suspend', 'accounts.reactivate', 'sessions.revoke', 'staff.manage', 'staff.manage', 'staff.manage', 'staff.manage'])

  assert.equal((await page.post(path, input(), { 'x-csrf-token': '' })).status, 403)
  assert.equal((await page.post(path, input(), { origin: 'https://example.test' })).status, 403)
  assert.equal((await core.browser().post(path, input())).status, 401)
  for (const wrong of [{}, { operationId: randomUUID() }, { reason: 'No operation' }, input({ reason: '' }), input({ reason: 'why' }), input({ reason: ' padded reason' }), input({ reason: 'two\nlines' }), input({ reason: 'x'.repeat(301) }),
    input({ reason: { $ne: '' } }), input({ operationId: 'one' }), input({ extra: 'x' }), input({ operationId: { $ne: '' } })]) assert.equal((await page.post(path, wrong)).status, 400, JSON.stringify(wrong))
  assert.equal((await page.get(path)).status, 404)

  core.pass(11 * minute)
  assert.equal((await page.post(path, input())).status, 428)
  assert.equal((await page.post('auth/prove', { code: '000000' })).status, 400)
  assert.equal((await page.get('auth/me')).status, 200, 'A wrong code does not end the session')
  assert.equal((await page.post(path, input())).status, 428)
  assert.equal(await status(), 'active')
  const fresh = code()
  assert.equal((await page.post('auth/prove', { code: fresh })).status, 200)
  assert.equal((await page.post('auth/prove', { code: fresh })).status, 400, 'A code works once')
  assert.deepEqual(outcomeOf(await page.post(path, input())), [200, 'succeeded'])
  assert.deepEqual((await core.events({ action: 'auth.prove' })).map(({ outcome }) => outcome), ['denied', 'succeeded', 'denied'])
})

test('Super Admins manage staff, but never themselves, and one always stays', { timeout: 40_000 }, async t => {
  const core = await commandCore(t), ada = await core.member('ada', 'super-admin'), bea = await core.member('bea', 'super-admin'), otto = await core.member('otto', 'viewer')
  const { items } = (await ada.page.get('staff')).body, id = Object.fromEntries(items.map(({ name, id }) => [name, id]))
  assert.deepEqual(items.map(({ id: _, createdAt: __, ...rest }) => rest)[2], { name: 'otto', role: 'viewer', status: 'active', enrolled: true })
  const send = (from, name, action, values) => from.page.post(`staff/${id[name]}/${action}`, input(values)).then(outcomeOf)
  assert.deepEqual(await send(ada, 'otto', 'role', { role: 'operator' }), [200, 'succeeded'])
  assert.equal((await otto.page.get('auth/me')).status, 401, 'A new role ends the sessions')
  assert.deepEqual(await send(ada, 'otto', 'role', { role: 'operator' }), [200, 'failed'])
  assert.deepEqual(await send(ada, 'otto', 'role', { role: 'owner' }), [400, undefined])
  assert.deepEqual(await send(ada, 'otto', 'disable'), [200, 'succeeded'])
  assert.deepEqual(await send(ada, 'otto', 'disable'), [200, 'failed'])
  assert.deepEqual(await send(ada, 'otto', 'enable'), [200, 'succeeded'])
  for (const [action, values] of [['role', { role: 'viewer' }], ['disable'], ['enable']]) assert.deepEqual(await send(ada, 'ada', action, values), [200, 'denied'])
  assert.equal((await ada.page.get('staff')).status, 200)

  // Both take the role from the other one at once. Only one of them can.
  for (let round = 0; round < 3; round++) {
    const answers = await Promise.all([send(ada, 'bea', 'role', { role: 'viewer' }), send(bea, 'ada', 'disable')])
    assert.equal(answers.filter(([status, outcome]) => status === 200 && outcome === 'succeeded').length, 1, JSON.stringify(answers))
    assert.ok(answers.every(([status]) => [200, 401, 403].includes(status)))
    assert.equal(await core.db.collection('admin_staff').countDocuments({ role: 'super-admin', status: 'active' }), 1)
    await core.db.collection('admin_staff').updateMany({ name: { $in: ['ada', 'bea'] } }, { $set: { role: 'super-admin', status: 'active' } })
    for (const { page, name, code } of [ada, bea]) {
      core.pass(minute)
      Object.assign(page, { cookie: '' })
      await page.post('auth/login', { name, password: 'synthetic staff password' })
      assert.equal((await page.post('auth/mfa', { code: code() })).status, 200)
    }
  }
})

test('the audit log can be filtered and paged, and holds nothing secret', { timeout: 40_000 }, async t => {
  const core = await commandCore(t), ada = await core.member('ada', 'super-admin'), otto = await core.member('otto', 'operator'), morgan = await player(core, 'Morgan')
  await otto.page.post(`accounts/${morgan.id}/suspend`, input())
  await otto.page.post('accounts/find-by-address', { address: 'morgan@example.test' })
  assert.equal((await otto.page.get('audit-logs')).status, 403)
  await core.members.disable('otto')
  const get = async path => { const { status, body } = await ada.page.get('audit-logs' + path); assert.equal(status, 200, path); return body.items }
  const all = await get('?limit=100'), [newest] = all
  assert.deepEqual([newest.action, newest.staff, newest.target.name], ['staff.disable', null, 'otto'])
  const suspension = all.find(({ action }) => action === 'accounts.suspend')
  assert.deepEqual({ ...suspension, id: 0, at: 0, requestId: 0 }, { id: 0, at: 0, action: 'accounts.suspend', outcome: 'succeeded', staff: { id: suspension.staff.id, name: 'otto' },
    target: { kind: 'account', id: morgan.id, name: null }, reason: 'Reported by three players', requestId: 0 })
  assert.deepEqual((await get('?target=' + morgan.id)).map(({ action }) => action), ['accounts.find-by-address', 'accounts.suspend'])
  assert.deepEqual((await get('?staff=OTTO&outcome=denied')).map(({ action }) => action), ['audit.read'])
  assert.deepEqual(await get('?action=accounts.suspend'), [suspension])
  assert.deepEqual(await get('?staff=nobody'), [])
  const first = (await ada.page.get('audit-logs?limit=3')).body
  assert.deepEqual([...first.items, ...(await get('?limit=100&cursor=' + first.nextCursor))], all)
  assert.deepEqual((await get('?sort=at&limit=100')).reverse(), all)
  for (const wrong of ['?outcome=maybe', '?action=X', '?staff=a', '?target=a b', '?reason=x', '?outcome[$ne]=x']) assert.equal((await ada.page.get('audit-logs' + wrong)).status, 400, wrong)
  assert.doesNotMatch(JSON.stringify(all), /example\.test|password"|operationId|synthetic/)

  await core.db.collection('admin_audit').insertMany(Array.from({ length: 2000 }, (_, at) => ({ _id: randomUUID(), at: new Date(Date.now() - at * 1000), action: 'accounts.read', outcome: 'succeeded', staffId: suspension.staff.id, targetKind: 'account', targetId: morgan.id })))
  await core.db.command({ profile: 2 })
  for (const path of ['audit-logs?', 'audit-logs?outcome=succeeded', 'audit-logs?action=accounts.read', 'audit-logs?staff=otto', 'audit-logs?target=' + morgan.id]) {
    const since = new Date()
    assert.equal((await ada.page.get(path)).body.items.length, 25)
    for (const { docsExamined, hasSortStage, planSummary } of await core.db.collection('system.profile').find({ ts: { $gte: since }, op: 'query', ns: /admin_audit$/ }).toArray()) assert.ok(docsExamined <= 26 && !hasSortStage && !/COLLSCAN/.test(planSummary), path + planSummary)
  }
  await core.db.command({ profile: 0 })
})

test('a suspension takes a connected player out of the running world', { timeout: 60_000 }, async t => {
  const world = await online(t), key = () => randomBytes(32).toString('base64')
  await migrateAdmin(world.config)
  Object.assign(world.env, { ADMIN_ENABLED: 'true', ADMIN_COMMANDS_ENABLED: 'true', ADMIN_ORIGIN: origin, ADMIN_ABUSE_KEY: key(), ADMIN_CSRF_KEY: key(), ADMIN_MFA_KEY: key() })
  const token = randomBytes(32).toString('base64url'), staffId = randomUUID(), later = new Date(Date.now() + 3_600_000)
  await world.db.collection('admin_staff').insertOne({ _id: staffId, name: 'otto', role: 'operator', status: 'active', createdAt: new Date(), revision: 0 })
  await world.db.collection('admin_sessions').insertOne({ _id: randomUUID(), tokenHash: hashToken(token), staffId, stage: 'active', createdAt: new Date(), verifiedAt: new Date(), expiresAt: later, endsAt: later })
  const core = await world.start(), account = await world.account('Pilot'), { client, runId } = await newCharacter(core, account)
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self)
  const base = core.url.replace(/^ws(.*)\/api.*/, 'http$1/api/v1/admin/'), headers = { origin, cookie: '__Host-salimon-admin=' + token, 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.7' }
  const { csrf } = await (await fetch(base + 'auth/me', { headers })).json(), { accountId } = await world.db.collection('characters').findOne({ _id: runId })
  const characters = async () => JSON.stringify(await world.db.collection('characters').find({ _id: runId }).project({ status: 1, ownedShipId: 1, accountId: 1 }).toArray()), before = await characters()
  const response = await fetch(`${base}accounts/${accountId}/suspend`, { method: 'POST', headers: { ...headers, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify(input()) })
  assert.deepEqual([response.status, (await response.json()).outcome], [200, 'succeeded'])
  await client.closed
  assert.equal(await characters(), before)
  assert.equal((await world.db.collection('accounts').findOne({ _id: accountId })).status, 'suspended')
})
