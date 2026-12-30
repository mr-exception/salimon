const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { test } = require('node:test')
const { loadAdminConfig } = require('../../dist/admin/config')
const { permissionsOf } = require('../../dist/admin/permissions')
const { runStaffCommand } = require('../../dist/admin/staff')
const { base32, matchTotp, totpCode, totpStep } = require('../../dist/admin/totp')
const { loadConfig } = require('../../dist/config')

const key = () => randomBytes(32).toString('base64')
const core = loadConfig({ NODE_ENV: 'test', API_PUBLIC_URL: 'https://core.example.test', CLIENT_PUBLIC_URL: 'https://example.test', CORS_ALLOWED_ORIGINS: 'https://example.test,https://preview.example.test' })
const valid = () => ({ ADMIN_ENABLED: 'true', AUTH_ENABLED: 'true', ADMIN_ORIGIN: 'https://backoffice.example.test', ADMIN_ABUSE_KEY: key(), ADMIN_CSRF_KEY: key(), ADMIN_MFA_KEY: key() })
const refuses = (env, variable) => assert.throws(() => loadAdminConfig(env, core), { variable })

test('administration is off by default and needs everything once it is on', () => {
  for (const ADMIN_ENABLED of [undefined, '', 'false']) assert.equal(loadAdminConfig({ ...valid(), ADMIN_ENABLED }, core), null)
  assert.equal(loadAdminConfig(valid(), core).origin, 'https://backoffice.example.test')
  refuses({ ...valid(), ADMIN_ENABLED: 'yes' }, 'ADMIN_ENABLED')
  for (const [ADMIN_COMMANDS_ENABLED, commands] of [[undefined, false], ['', false], ['false', false], ['true', true]]) assert.equal(loadAdminConfig({ ...valid(), ADMIN_COMMANDS_ENABLED }, core).commands, commands)
  refuses({ ...valid(), ADMIN_COMMANDS_ENABLED: 'yes' }, 'ADMIN_COMMANDS_ENABLED')
  refuses({ ...valid(), AUTH_ENABLED: 'false' }, 'ADMIN_ENABLED')
  for (const name of ['ADMIN_ABUSE_KEY', 'ADMIN_CSRF_KEY', 'ADMIN_MFA_KEY']) for (const bad of [undefined, 'short', key() + ' ']) refuses({ ...valid(), [name]: bad }, name)
})

test('the origin is exact, uses HTTPS and is never one of the players', () => {
  for (const ADMIN_ORIGIN of [undefined, 'http://backoffice.example.test', 'https://backoffice.example.test/', 'https://*.example.test/x', 'https://example.test',
    'https://preview.example.test', 'https://core.example.test']) refuses({ ...valid(), ADMIN_ORIGIN }, 'ADMIN_ORIGIN')
})

test('no key serves two purposes', () => {
  const same = key()
  refuses({ ...valid(), ADMIN_ABUSE_KEY: same, ADMIN_MFA_KEY: same }, 'ADMIN_KEYS')
  for (const other of ['AUTH_ABUSE_KEY', 'AUTH_CSRF_KEY', 'AUTH_OIDC_FLOW_KEY', 'MAIL_PAYLOAD_KEY', 'MAIL_SUPPRESSION_KEY', 'GAMEPLAY_TRANSFER_KEY']) {
    refuses({ ...valid(), ADMIN_CSRF_KEY: same, [other]: same }, 'ADMIN_KEYS')
  }
})

test('codes follow RFC 6238', () => {
  const secret = Buffer.from('12345678901234567890')
  assert.equal(base32(secret), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
  // The vectors of the RFC have eight digits. An app shows the last six.
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) {
    assert.equal(totpCode(secret, Math.floor(seconds / 30)), code)
  }
  const now = new Date('2026-12-30T10:00:00Z'), step = totpStep(now)
  for (const near of [step - 1, step, step + 1]) assert.equal(matchTotp(secret, totpCode(secret, near), now), near)
  for (const wrong of [totpCode(secret, step - 2), totpCode(secret, step + 2), '', '12345', '1234567', 'abcdef']) assert.equal(matchTotp(secret, wrong, now), undefined)
})

test('the approved roles', () => {
  const [viewer, operator, superAdmin] = ['viewer', 'operator', 'super-admin'].map(role => permissionsOf(role))
  assert.equal(viewer.length, 10)
  assert.ok(viewer.every(permission => permission.endsWith('.read')) && !viewer.includes('audit.read'))
  assert.deepEqual(operator, [...viewer, 'accounts.read-address'])
  assert.deepEqual(superAdmin, [...operator, 'audit.read'])
  const commands = ['accounts.suspend', 'accounts.reactivate', 'sessions.revoke']
  assert.deepEqual(permissionsOf('viewer', true), viewer)
  assert.deepEqual(permissionsOf('operator', true), [...operator, ...commands])
  assert.deepEqual(permissionsOf('super-admin', true), [...superAdmin, ...commands, 'staff.manage'])
  for (const unknown of ['', 'admin', 'constructor', '__proto__']) assert.deepEqual(permissionsOf(unknown, true), [])
})

test('the staff command opens the database only for a complete command', async () => {
  for (const args of [[], ['add'], ['add', 'ada'], ['add', 'ada', 'owner'], ['add', 'ada', 'viewer', 'x'], ['reset'], ['reset', 'ada', 'viewer'], ['role', 'ada'], ['list', 'ada'], ['delete', 'ada']]) {
    assert.equal(await runStaffCommand(args, () => assert.fail('must not open')), undefined, args.join(' '))
  }
})
