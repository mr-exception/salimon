import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { decodeGameplayCommand, encodeGameplayMessage, type GameplayMessage, type VisibleSnapshot } from '../../core/src/gameplay-network/protocol.ts'
import { ConnectionLost, OnlineConnection, type SessionState } from './online/connection.ts'
import { OnlineSession } from './online/session.ts'
import { GROUND, onlineCatalog } from './online/world.ts'

const settled = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve() }
type Body<Message> = Message extends unknown ? Omit<Message, 'version'> : never

class FakeSocket {
  onopen: WebSocket['onopen'] = null
  onmessage: WebSocket['onmessage'] = null
  onclose: WebSocket['onclose'] = null
  onerror: WebSocket['onerror'] = null
  closed = false
  readonly sent: ReturnType<typeof decodeGameplayCommand>[] = []
  readonly url: string
  constructor(url: string) { this.url = url }
  send(text: string) { this.sent.push(decodeGameplayCommand(text)) }
  close() { this.closed = true }
  raw(data: string) { this.onmessage?.call(this as unknown as WebSocket, { data } as MessageEvent) }
  say(message: Body<GameplayMessage>) { this.raw(encodeGameplayMessage({ version: 1, ...message } as GameplayMessage)) }
  end(code: number, reason = '') { this.onclose?.call(this as unknown as WebSocket, { code, reason } as CloseEvent) }
  async answer(status: 'accepted' | 'rejected' | 'unavailable', result?: Record<string, unknown>) {
    const { sequence, operationId } = this.sent.at(-1)!
    this.say({ kind: 'receipt', sequence, status, ...(operationId && { operationId }), ...(result && { result }) })
    await settled()
  }
  world(tick: number, self: Partial<NonNullable<VisibleSnapshot['self']>> | null = {}, extra: Partial<VisibleSnapshot> = {}) {
    this.say({ kind: 'snapshot', tick: String(tick), catalogRevision: onlineCatalog.revision,
      entities: self ? [{ id: 'me', kind: 'character', revision: '0', posture: 'standing',
        position: { frameId: onlineCatalog.groundFrame, cells: ['0', '0', '0'], offsets: ['0', '2741085', '40'] } }] : [],
      ...(self && { self: { characterId: 'me', lastProcessedInputSequence: '0', ...self } }), ...extra })
  }
}

async function open(t: TestContext, session: () => SessionState = () => 'eligible') {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const sockets: FakeSocket[] = []
  const connection = new OnlineConnection({ origin: 'https://core.example.invalid', session: async () => session(),
    open: url => { const socket = new FakeSocket(url); sockets.push(socket); return socket } })
  const online = new OnlineSession(connection)
  connection.connect()
  await settled()
  t.after(() => connection.close())
  const pass = async (ms: number) => { t.mock.timers.tick(ms); await settled() }
  return { connection, online, sockets, pass, latest: () => sockets.at(-1)! }
}

async function play(t: TestContext, session?: () => SessionState) {
  const client = await open(t, session)
  client.latest().say({ kind: 'connected', connectionId: 'c1' })
  await client.latest().answer('accepted', { kind: 'reconnected', frame: {} })
  client.latest().world(100)
  return client
}

test('an account without a character is asked first, and one operation creates it', async t => {
  const { connection, latest, sockets, pass } = await open(t)
  assert.equal(latest().url, 'wss://core.example.invalid/api/v1/gameplay')
  latest().world(1, null)
  latest().say({ kind: 'connected', connectionId: 'c1' })
  assert.deepEqual(latest().sent[0]!.intent, { kind: 'enter' })
  await latest().answer('accepted', { kind: 'no-run' })
  assert.deepEqual(connection.status, { kind: 'no-character' })
  assert.equal(latest().sent.length, 1)

  const lost = assert.rejects(connection.begin(), ConnectionLost)
  await settled()
  const { operationId, intent } = latest().sent.at(-1)!
  assert.equal(intent.kind, 'provision')
  latest().end(1006)
  await lost
  await pass(500)
  assert.equal(sockets.length, 2)
  latest().say({ kind: 'connected', connectionId: 'c2' })
  await latest().answer('accepted', { kind: 'no-run' })
  const begun = connection.begin()
  await settled()
  assert.equal(latest().sent.at(-1)!.operationId, operationId)
  await latest().answer('accepted', { kind: 'provisioned' })
  assert.deepEqual(latest().sent.at(-1)!.intent, { kind: 'enter' })
  await latest().answer('accepted', { kind: 'admitted', frame: {} })
  await begun
  assert.equal(connection.live, false)
  latest().world(5)
  assert.equal(connection.live, true)
})

test('a lost connection blocks the character, resets prediction and returns by itself', async t => {
  const { connection, online, latest, sockets, pass } = await play(t)
  assert.ok(online.frame(1000, [0, -1]))
  assert.deepEqual(latest().sent.at(-1)!.intent, { kind: 'move', x: 0, y: -1 })
  const unanswered = assert.rejects(connection.request({ kind: 'prepare-logout' }, 'op-1'), ConnectionLost)
  const first = latest()
  first.end(1006)
  await unanswered
  assert.equal(connection.live, false)
  assert.equal(connection.self?.characterId, 'me')
  assert.equal(connection.status.kind, 'offline')
  assert.equal(online.frame(1100, [0, -1]), undefined)
  await assert.rejects(connection.request({ kind: 'prepare-logout' }, 'op-1'), ConnectionLost)
  assert.equal(first.sent.length, 3)

  await pass(500)
  assert.equal(sockets.length, 2)
  assert.deepEqual(connection.status, { kind: 'connecting', returning: true })
  latest().say({ kind: 'connected', connectionId: 'c2' })
  // Core may still be ending the previous connection.
  await latest().answer('rejected')
  await pass(500)
  await latest().answer('accepted', { kind: 'reconnected', frame: {} })
  assert.equal(online.frame(2000, [0, 0]), undefined)
  // The new connection may start at any tick. Nothing of the old one is replayed.
  latest().world(50)
  assert.deepEqual(online.frame(2100, [0, 0])?.own.spot.point, [0, 40])
  const { sequence } = latest().sent.at(-1)!
  assert.equal(sequence, '2')
})

test('waits longer between failed attempts, and refuses to wait forever for a silent Core', async t => {
  const { connection, latest, sockets, pass } = await open(t)
  for (const [index, delay] of [500, 1000, 2000, 4000, 8000, 15_000, 15_000].entries()) {
    latest().end(1006)
    assert.equal(connection.status.kind, 'offline')
    await pass(delay - 1)
    assert.equal(sockets.length, index + 1)
    await pass(1)
    assert.equal(sockets.length, index + 2)
  }
  latest().say({ kind: 'connected', connectionId: 'c1' })
  await latest().answer('accepted', { kind: 'reconnected', frame: {} })
  latest().world(100)
  await pass(4999)
  assert.equal(connection.live, true)
  const silent = latest()
  await pass(1)
  assert.equal(connection.status.kind, 'offline')
  assert.equal(silent.closed, true)
})

test('a replaced connection, a signed-out account and an unknown world end without a retry', async t => {
  await t.test('replaced', async t => {
    const { connection, latest, sockets, pass } = await play(t)
    latest().end(1008, 'Session replaced')
    assert.deepEqual(connection.status, { kind: 'ended', reason: 'replaced' })
    await pass(60_000)
    assert.equal(sockets.length, 1)
    connection.connect()
    await settled()
    assert.equal(sockets.length, 2)
  })
  await t.test('signed out', async t => {
    let session: SessionState = 'eligible'
    const { connection, latest, sockets, pass } = await play(t, () => session)
    session = 'anonymous'
    latest().end(1008, 'Session unavailable')
    await pass(500)
    assert.deepEqual(connection.status, { kind: 'ended', reason: 'anonymous' })
    assert.equal(sockets.length, 1)
  })
  await t.test('another catalog', async t => {
    const { connection, latest, pass } = await play(t)
    latest().world(101, {}, { catalogRevision: 'starter-zone-s000007-v5' })
    assert.deepEqual(connection.status, { kind: 'ended', reason: 'incompatible' })
    assert.equal(latest().closed, true)
    await pass(60_000)
    assert.equal(connection.live, false)
  })
  await t.test('another protocol', async t => {
    const { connection, latest } = await play(t)
    latest().raw('{"version":2,"kind":"snapshot"}')
    assert.deepEqual(connection.status, { kind: 'ended', reason: 'incompatible' })
  })
})

test('an unreachable account service is an outage, not a sign-out', async t => {
  const { connection, sockets, pass } = await open(t, () => 'unavailable')
  assert.equal(connection.status.kind, 'offline')
  await pass(500)
  assert.equal(connection.status.kind, 'offline')
  assert.equal(sockets.length, 0)
})

test('a character that dies is reported with its cause', async t => {
  const { connection, latest } = await play(t)
  latest().world(200, null)
  assert.equal(connection.live, false)
  assert.deepEqual(latest().sent.at(-1)!.intent, { kind: 'enter' })
  await latest().answer('accepted', { kind: 'terminal', outcome: { cause: 'starvation' } })
  assert.deepEqual(connection.status, { kind: 'no-character', cause: 'starvation' })
})

test('key changes merge while Core is behind, and a route ends only on real input', async t => {
  const { connection, latest } = await play(t)
  const moves = () => latest().sent.filter(({ intent }) => intent.kind === 'move').length
  assert.equal(connection.steer([0, 0], 0), undefined)
  assert.equal(connection.steer([0, 1], 0), 2)
  assert.equal(connection.steer([0, 1], 100), undefined)
  assert.equal(connection.steer([1, 1], 40), undefined)
  assert.equal(connection.steer([1, 1], 60), 3)
  assert.equal(connection.steer([1, 0], 120), 4)
  // Three commands wait for an answer, so the next change has to wait too.
  assert.equal(connection.steer([0, 0], 180), undefined)
  await latest().answer('accepted')
  assert.equal(connection.steer([0, 0], 240), 5)
  assert.equal(moves(), 4)
  await latest().answer('accepted')
  assert.equal(connection.walkTo(onlineCatalog.groundFrame, [1, 2]), 6)
  await latest().answer('accepted')
  assert.equal(connection.steer([0, 0], 500), undefined)
  assert.equal(connection.halt(), 7)
  assert.equal(connection.halt(), undefined)
})

test('a snapshot older than the newest one is dropped', async t => {
  const { connection, latest } = await play(t)
  const { view } = connection
  latest().world(99)
  assert.equal(connection.view, view)
})

test('a chosen destination shows from the request until the route ends', async t => {
  const { online, latest } = await play(t)
  const spot = { space: GROUND, point: [3, 40] } as const
  online.walkTo(spot)
  const { sequence, intent } = latest().sent.at(-1)!
  assert.deepEqual(intent, { kind: 'walk-to', frameId: onlineCatalog.groundFrame, x: 3, y: 40 })
  latest().world(103)
  assert.deepEqual(online.destination, spot)
  latest().world(106, { lastProcessedInputSequence: sequence, route: 'moving' })
  assert.deepEqual(online.destination, spot)
  latest().world(109, { lastProcessedInputSequence: sequence, route: 'arrived' })
  assert.equal(online.destination, undefined)

  online.walkTo(spot)
  online.halt()
  assert.equal(online.destination, undefined)
})
