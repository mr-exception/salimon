import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { encodeGameplayMessage, unsupportedVersion } from '../../core/src/gameplay-network/protocol.ts'
import { openPreviewSession } from './authPreview/session.ts'
import { OnlineConnection } from './online/connection.ts'

/** What the page writes to the console, as [level, event, details, error]. */
function reports(t: TestContext) {
  const seen: unknown[][] = []
  for (const level of ['info', 'warn', 'error'] as const) t.mock.method(console, level, (...args: unknown[]) => { seen.push([level, ...args]) })
  return seen
}
const settled = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve() }

test('every end of a connection names its cause and the ID in the log of Core', async t => {
  const seen = reports(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const socket: Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose' | 'onerror'> =
    { send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null }
  const connection = new OnlineConnection({ origin: 'https://core.example.invalid', session: async () => 'eligible', open: () => socket })
  const again = async (ms = 0) => {
    if (ms) t.mock.timers.tick(ms); else connection.connect()
    await settled()
    hear(encodeGameplayMessage({ version: 21, kind: 'connected', connectionId: 'c1' }))
  }
  const hear = (data: string) => socket.onmessage!.call(socket as WebSocket, { data } as MessageEvent)
  const end = (code: number, reason: string) => socket.onclose!.call(socket as WebSocket, { code, reason } as CloseEvent)
  await again()
  end(1013, 'Gameplay unavailable')
  await again(500)
  t.mock.timers.tick(5000)
  await again()
  hear('not a message')
  await again()
  end(1008, unsupportedVersion)
  connection.close()
  await settled()
  const known = { connectionId: 'c1' }
  const connected = ['info', '[salimon] connected', known]
  assert.deepEqual(seen.map(([level, event, details]) => [level, event, details]), [
    connected, ['warn', '[salimon] connection lost', { cause: 'closed', code: 1013, reason: 'Gameplay unavailable', ...known, failures: 1, retryMs: 500 }],
    connected, ['warn', '[salimon] connection lost', { cause: 'silence', withinMs: 5000, ...known, failures: 2, retryMs: 1000 }],
    connected, ['error', '[salimon] message not understood', { ...known, protocol: 'salimon.gameplay.v21' }],
    ['error', '[salimon] connection ended', { reason: 'incompatible', ...known }],
    connected, ['error', '[salimon] connection ended', { reason: 'incompatible', ...known }],
  ])
})

test('a failed account request is reported with its route and request ID, never with what was typed', async t => {
  const seen = reports(t)
  const answers = [() => new Response(null, { status: 503, headers: { 'x-request-id': 'r1' } }), () => { throw TypeError('Failed to fetch') }, () => new Response(null, { status: 401 })]
  const session = openPreviewSession('https://core.example.invalid', async () => answers.shift()!())
  for (let count = 0; count < 3; count++) await session.login('sentinel@example.invalid', 'sentinel password')
  assert.deepEqual(seen.map(([level, event, details]) => [level, event, details]), [
    ['error', '[salimon] account request failed', { route: 'login', method: 'POST', status: 503, requestId: 'r1' }],
    ['error', '[salimon] account request got no answer', { route: 'login', method: 'POST' }],
  ])
  assert.doesNotMatch(JSON.stringify(seen), /sentinel/)
})
