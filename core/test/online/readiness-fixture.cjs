const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { hashNewPassword } = require('../../dist/auth/password')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { connect, database, entryPoint, until } = require('./fixture.cjs')

const password = 'synthetic readiness password'

/** The compiled Core behind its real HTTP sign-in, reached as the trusted ingress would reach it. */
async function deployment(t, overrides, options) {
  const env = await database(t)
  const entry = await entryPoint(env, overrides, options)
  const base = `http://127.0.0.1:${entry.port}/api/v1/`
  const url = `ws://127.0.0.1:${entry.port}${gameplayPath}`
  const origin = env.config.clientPublicUrl

  const request = (method, path, { body, headers } = {}) => fetch(base + path, { method,
    headers: { origin, 'x-forwarded-proto': 'https', ...(body && { 'content-type': 'application/json' }), ...headers },
    ...(body && { body: JSON.stringify(body) }) })

  /** An existing player. Registration needs a live CAPTCHA and is covered by the registration tests. */
  async function register(username) {
    const { id } = await env.account(username)
    const passwordHash = await hashNewPassword(password, async () => 'A'.repeat(35) + ':0')
    await env.db.collection('accounts').updateOne({ _id: id }, { $set: { passwordHash, emailVerifiedAt: new Date() } })
    return id
  }
  async function signIn(identifier) {
    const response = await request('POST', 'auth/login', { body: { identifier, password } })
    assert.equal(response.status, 200)
    const cookies = response.headers.getSetCookie()
    assert.ok(cookies.length === 2 && cookies.every(value => /; HttpOnly; Secure; SameSite=Strict/.test(value)))
    const cookie = cookies.map(value => value.split(';')[0]).join('; ')
    const { csrf } = await response.json()
    return { cookie, csrf, token: cookies[0].split(';')[0].split('=')[1],
      call: (method, path, headers = { 'x-csrf-token': csrf }) => request(method, path, { headers: { cookie, ...headers } }) }
  }
  /** Connect as soon as Core admits players again. */
  const join = session => until(async () => connect(url, session.token).catch(() => null), 'Core did not admit the player')
  return { ...env, ...entry, url, request, register, signIn, join }
}

const entity = (client, id) => client.last().entities.find(entry => entry.id === id)
const place = entry => entry.position.offsets.map(Number)
const act = (client, action, targetId) => client.ask({ kind: 'interact', action, targetId })

/** Provision and enter one character. */
async function begin(client) {
  const { status, result } = await client.ask({ kind: 'provision' }, randomUUID())
  assert.equal(status, 'accepted')
  assert.equal((await client.ask({ kind: 'enter' })).result.kind, 'admitted')
  await client.see(({ self }) => self?.characterId === result.runId)
  return result
}

module.exports = { act, begin, deployment, entity, place }
