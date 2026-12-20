import assert from 'node:assert/strict'
import test from 'node:test'
import { openPreviewSession } from './authPreview/session.ts'

const origin = 'https://core.example.invalid'
const account = { username: 'Fixture', emailVerified: false, verificationDeadline: '2026-12-20T00:00:00.000Z',
  accountAccess: true, gameplayAccess: false, sessionId: 'server-only', csrf: 'server-only' }

test('restores an expired access session once for concurrent readers without exposing session data', async () => {
  const calls: string[] = []
  const transport: typeof fetch = async (input, options) => {
    assert.equal(options?.credentials, 'include')
    assert.equal(options?.cache, 'no-store')
    assert.equal(options?.redirect, 'error')
    const url = new URL(String(input))
    assert.equal(url.origin, origin)
    calls.push(url.pathname.split('/').at(-1)!)
    if (calls.length === 1) return new Response(null, { status: 401 })
    if (calls.length === 2) return Response.json({ csrf: 'a'.repeat(43) })
    if (calls.length === 3) {
      const headers = new Headers(options?.headers)
      assert.equal(options?.method, 'POST')
      assert.equal(headers.get('x-csrf-token'), 'a'.repeat(43))
      assert.match(headers.get('x-refresh-request')!, /^[a-f0-9-]{36}$/)
      return Response.json({})
    }
    return Response.json(account)
  }
  const session = openPreviewSession(origin, transport)
  const first = session.read()
  assert.equal(first, session.read())
  assert.deepEqual(await first, { kind: 'account', account: {
    username: 'Fixture', emailVerified: false, verificationDeadline: account.verificationDeadline, gameplayAccess: false,
  } })
  assert.deepEqual(calls, ['me', 'csrf', 'refresh', 'me'])
})

test('distinguishes revocation, provider outage, invalid account data and cross-tab refresh conflict', async () => {
  const replay = (...results: Response[]) => openPreviewSession(origin, async () => results.shift()!)
  const response = (status: number) => new Response(null, { status })
  assert.deepEqual(await replay(response(401), response(401)).read(), { kind: 'anonymous' })
  assert.deepEqual(await replay(response(503)).read(), { kind: 'unavailable' })
  assert.deepEqual(await replay(Response.json({ ...account, accountAccess: false })).read(), { kind: 'unavailable' })
  assert.deepEqual(await openPreviewSession(origin, async () => { throw Error('network unavailable') }).read(), { kind: 'unavailable' })
  assert.deepEqual(await replay(response(401), Response.json({ csrf: 'a'.repeat(43) }), response(409),
    response(401)).read(), { kind: 'anonymous' })
  assert.throws(() => openPreviewSession('http://core.example.invalid'), /Invalid private/)
  assert.throws(() => openPreviewSession(origin + '/credential-forwarder'), /Invalid private/)
  assert.throws(() => openPreviewSession('https://name:pw@core.example.invalid'), /Invalid private/)
})

test('sign-out obtains current CSRF through cookie custody and never stores credentials', async () => {
  const calls: string[] = []
  const session = openPreviewSession(origin, async (input, options) => {
    const route = new URL(String(input)).pathname.split('/').at(-1)!
    calls.push(route)
    assert.equal(options?.credentials, 'include')
    if (route === 'csrf') return Response.json({ csrf: 'b'.repeat(43) })
    assert.equal(options?.method, 'POST')
    assert.equal(new Headers(options.headers).get('x-csrf-token'), 'b'.repeat(43))
    return new Response(null, { status: 204 })
  })
  assert.deepEqual(await session.logout(), { kind: 'anonymous' })
  assert.deepEqual(calls, ['csrf', 'logout'])
})

test('password login sends optional verification only for the current request', async () => {
  const bodies: unknown[] = []
  const session = openPreviewSession(origin, async (_input, options) => {
    bodies.push(JSON.parse(String(options?.body)))
    return new Response(null, { status: 401 })
  })
  assert.deepEqual(await session.login('pilot', 'fixture-password', 'fixture-verification'), { kind: 'anonymous' })
  assert.deepEqual(await session.login('pilot', 'fixture-password'), { kind: 'anonymous' })
  assert.deepEqual(bodies, [
    { identifier: 'pilot', password: 'fixture-password', captcha: 'fixture-verification' },
    { identifier: 'pilot', password: 'fixture-password' },
  ])
})
