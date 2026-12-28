import assert from 'node:assert/strict'
import test from 'node:test'
import { googleReturn } from './authPreview/googleReturn.ts'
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

test('a Google sign-in names the screen that it returns to, and a link does not', async () => {
  const sent: Array<{ route: string; body: unknown }> = []
  const google = 'https://accounts.google.com/o/oauth2/v2/auth?state=fixture'
  let authorizationUrl = google
  const session = openPreviewSession(origin, async (input, options) => {
    const route = new URL(String(input)).pathname.replace('/api/v1/auth/', '')
    if (route === 'csrf') return Response.json({ csrf: 'c'.repeat(43) })
    sent.push({ route, body: JSON.parse(String(options?.body)) })
    return Response.json({ authorizationUrl })
  })
  assert.equal(await session.beginGoogle('game', ''), google)
  assert.equal(await session.beginGoogle('account-preview', 'fixture-check'), google)
  assert.equal(await session.beginGoogle('link', 'fixture-check'), google)
  assert.deepEqual(sent, [
    { route: 'google', body: { returnTo: 'game' } },
    { route: 'google', body: { captcha: 'fixture-check', returnTo: 'account-preview' } },
    { route: 'google/link', body: { captcha: 'fixture-check' } },
  ])
  for (authorizationUrl of ['https://accounts.google.com.evil.invalid/o/oauth2/v2/auth', 'http://accounts.google.com/o/oauth2/v2/auth',
    'https://accounts.google.com/elsewhere', 'https://name@accounts.google.com/o/oauth2/v2/auth']) {
    assert.equal(await session.beginGoogle('game', ''), 'rejected', authorizationUrl)
  }
})

test('only Core says whether a Google registration is open', async () => {
  const answer = (response: Response) => openPreviewSession(origin, async input => {
    assert.equal(String(input), origin + '/api/v1/auth/google/pending')
    return response
  }).pendingRegistration()
  assert.equal(await answer(Response.json({ pending: true })), true)
  assert.equal(await answer(Response.json({ pending: false })), false)
  assert.equal(await answer(Response.json({ pending: 'yes' })), false)
  assert.equal(await answer(new Response(null, { status: 404 })), false)
  assert.equal(await answer(new Response(null, { status: 503 })), 'unavailable')
  assert.equal(await openPreviewSession(origin, async () => { throw Error('network unavailable') }).pendingRegistration(), 'unavailable')
})

test('a hint counts only on the return address of its own screen', () => {
  const at = (pathname: string, search = '') => ({ pathname, search })
  assert.deepEqual(googleReturn('game', at('/auth/google/return', '?google=registration')), { hint: 'registration' })
  assert.deepEqual(googleReturn('game', at('/auth/google/return', '?google=%3Cscript%3E')), { hint: undefined })
  assert.deepEqual(googleReturn('game', at('/auth/google/return')), { hint: undefined })
  assert.equal(googleReturn('game', at('/', '?google=signed-in')), undefined)
  assert.equal(googleReturn('game', at('/account-preview/google/return', '?google=signed-in')), undefined)
  assert.deepEqual(googleReturn('account-preview', at('/account-preview/google/return', '?google=canceled')), { hint: 'canceled' })
})
