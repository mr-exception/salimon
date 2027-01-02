import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { decodeGameplayCommand, encodeGameplayMessage, type GameplayMessage, type GameplayReceipt, type VisibleSnapshot } from '../../core/src/gameplay-network/protocol.ts'
import { ConnectionLost, NoStart, OnlineConnection, type SessionState } from './online/connection.ts'
import { ObjectCommands } from './online/objectCommands.ts'
import { OnlineSession } from './online/session.ts'
import type { Use } from './online/uses.ts'
import { GROUND } from './online/world.ts'
import { onlineWorlds } from './online/worlds.ts'

const [home] = onlineWorlds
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
  say(message: Body<GameplayMessage>) { this.raw(encodeGameplayMessage({ version: 23, ...message } as GameplayMessage)) }
  end(code: number, reason = '') { this.onclose?.call(this as unknown as WebSocket, { code, reason } as CloseEvent) }
  async answer(status: GameplayReceipt, result?: Record<string, unknown>) {
    const { sequence, operationId } = this.sent.at(-1)!
    this.say({ kind: 'receipt', sequence, status, ...(operationId && { operationId }), ...(result && { result }) })
    await settled()
  }
  world(tick: number, self: Partial<NonNullable<VisibleSnapshot['self']>> | null = {}, extra: Partial<VisibleSnapshot> = {}) {
    this.say({ kind: 'snapshot', tick: String(tick), epochS: 0, catalogRevision: home.revision,
      entities: self ? [{ id: 'me', kind: 'character', revision: '0', posture: 'standing',
        position: { frameId: home.groundFrame, cells: ['0', '0', '0'], offsets: ['0', '2741085', '40'] } }] : [],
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

test('without a ready start the player can ask again with the same request', async t => {
  const { connection, latest } = await open(t)
  latest().say({ kind: 'connected', connectionId: 'c1' })
  await latest().answer('accepted', { kind: 'no-run' })
  const refused = assert.rejects(connection.begin(), (error: unknown) => error instanceof NoStart && error.retryAfterS === 30)
  await settled()
  const { operationId } = latest().sent.at(-1)!
  await latest().answer('unavailable', { kind: 'no-start', retryAfterS: 30 })
  await refused
  assert.deepEqual(connection.status, { kind: 'no-character' })
  const begun = connection.begin()
  await settled()
  assert.equal(latest().sent.at(-1)!.operationId, operationId)
  await latest().answer('accepted', { kind: 'provisioned' })
  await latest().answer('accepted', { kind: 'admitted', frame: {} })
  await begun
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
  await t.test('a Core with another version', async t => {
    const { connection, latest, sockets, pass } = await open(t)
    latest().end(1008, 'Unsupported version')
    assert.deepEqual(connection.status, { kind: 'ended', reason: 'incompatible' })
    await pass(60_000)
    assert.equal(sockets.length, 1)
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
  assert.equal(connection.walkTo(home.groundFrame, [1, 2]), 6)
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
  assert.deepEqual(intent, { kind: 'walk-to', frameId: home.groundFrame, x: 3, y: 40 })
  const way = (...points: [number, number][]) => ({ frameId: home.groundFrame, points })
  // What Core still reports about an earlier walk says nothing about this one.
  latest().world(103, { lastProcessedInputSequence: '1', route: 'moving', way: way([-9, 40]) })
  assert.deepEqual(online.walk, { requested: spot })
  latest().world(105, { lastProcessedInputSequence: sequence, route: 'planning' })
  assert.deepEqual(online.walk, { requested: spot })
  latest().world(106, { lastProcessedInputSequence: sequence, route: 'moving', way: way([1, 42], [3, 40]) })
  assert.deepEqual(online.walk, { requested: spot, way: { space: GROUND, points: [[1, 42], [3, 40]], beside: false } })
  latest().world(107, { lastProcessedInputSequence: sequence, route: 'moving', way: way([3, 41]) })
  assert.deepEqual(online.walk?.way, { space: GROUND, points: [[3, 41]], beside: true })
  // A late snapshot does not bring the earlier turn back.
  latest().world(106, { lastProcessedInputSequence: sequence, route: 'moving', way: way([1, 42], [3, 41]) })
  assert.equal(online.walk?.way?.points.length, 1)
  latest().world(109, { lastProcessedInputSequence: sequence, route: 'arrived' })
  assert.equal(online.walk, undefined)
  await latest().answer('accepted')

  online.walkTo(spot)
  const again = latest().sent.at(-1)!.sequence
  latest().world(112, { lastProcessedInputSequence: again, route: 'moving', way: way([3, 40]) })
  assert.equal(online.connection.view?.self?.way?.points.length, 1)
  // Another click, a key, Escape, a failure and a lost connection each end it at once.
  online.walkTo({ space: GROUND, point: [5, 40] })
  assert.deepEqual(online.walk, { requested: { space: GROUND, point: [5, 40] } })
  await latest().answer('accepted')
  online.frame(1000, [0, 1])
  assert.equal(online.walk, undefined)
  await latest().answer('accepted')
  online.walkTo(spot)
  online.halt()
  assert.equal(online.walk, undefined)
  await latest().answer('accepted')
  online.walkTo(spot)
  latest().world(115, { lastProcessedInputSequence: latest().sent.at(-1)!.sequence, route: 'failed' })
  assert.equal(online.walk, undefined)
  await latest().answer('accepted')
  online.walkTo(spot)
  latest().end(1006)
  assert.equal(online.walk, undefined)
})

test('an action chosen from afar walks there, happens once, and ends with any other step', async t => {
  const { online, latest, connection } = await play(t)
  const commands = new ObjectCommands(online), done: Use[] = []
  commands.execute = use => { done.push(use) }
  const object = { kind: 'outcrop', id: 'ore' } as const
  const at = (id: string, kind: 'character' | 'object', x: number, extra = {}) => ({ id, kind, revision: '0', ...extra,
    position: { frameId: home.groundFrame, cells: ['0', '0', '0'] as [string, string, string], offsets: [String(x), '2741085', '40'] as [string, string, string] } })
  let tick = 200
  const world = async (self: Parameters<FakeSocket['world']>[1], x = 0, remaining: number | null = 3) => {
    latest().world(tick += 3, self, { entities: [at('me', 'character', x, { posture: 'standing' }), ...remaining === null ? [] : [at('ore', 'object', 9, { deposit: { itemId: 'mineral', remaining } })]] })
    await settled()
  }
  const { sent } = latest()
  /** Choose, and return the sequence of the walk that this started. */
  const choose = async () => {
    await world({})
    commands.choose(object, 'outcrop')
    const { intent, sequence } = sent.at(-1)!
    assert.deepEqual(intent, { kind: 'approach', targetId: 'ore' })
    assert.equal(commands.state().phase, 'approaching')
    await latest().answer('accepted')
    return sequence
  }

  let sequence = await choose()
  // An arrival that belongs to an earlier walk proves nothing.
  await world({ lastProcessedInputSequence: '1', route: 'arrived' }, 8)
  await world({ lastProcessedInputSequence: sequence, route: 'moving' }, 4)
  assert.equal(done.length, 0)
  await world({ lastProcessedInputSequence: sequence, route: 'arrived' }, 8)
  await world({ lastProcessedInputSequence: sequence, route: 'arrived' }, 8)
  assert.deepEqual(done, [{ kind: 'outcrop', id: 'ore', itemId: 'mineral' }])
  assert.equal(commands.state().phase, 'idle')

  // In reach already, it happens at once and without a step.
  let { length } = sent
  commands.choose(object, 'outcrop')
  assert.deepEqual([done.length, sent.length], [2, length])

  for (const [name, end, self, x, remaining, phase] of [
    ['another click', () => online.walkTo({ space: GROUND, point: [5, 40] }), {}, 8, 3, 'idle'],
    ['a key', () => online.frame(1e6, [0, 1]), {}, 8, 3, 'idle'],
    ['Escape', () => commands.stop(), {}, 8, 3, 'idle'],
    ['a failed walk', () => {}, { route: 'failed' }, 4, 3, 'failed'],
    ['an empty outcrop', () => {}, {}, 8, 0, 'failed'],
    ['an outcrop that is gone', () => {}, {}, 8, null, 'failed'],
    ['an end out of reach', () => {}, {}, 4, 3, 'failed'],
  ] as const) {
    sequence = await choose()
    end()
    if (sent.at(-1)!.sequence !== sequence) await latest().answer('accepted')
    await world({ lastProcessedInputSequence: sequence, route: 'arrived', ...self }, x, remaining)
    if (sent.at(-1)!.sequence !== sequence) await latest().answer('accepted')
    assert.equal(commands.state().phase, phase, name)
    assert.equal(done.length, 2, name)
    online.frame(2e6, [0, 0])
    if (connection.halt() !== undefined) await latest().answer('accepted')
    await settled()
  }

  // Core can turn the walk itself down.
  await world({})
  commands.choose(object, 'outcrop')
  await latest().answer('rejected')
  assert.equal(commands.state().phase, 'failed')

  await choose()
  latest().end(1006)
  await settled()
  assert.equal(commands.state().phase, 'idle')
  length = sent.length
  t.mock.timers.tick(5000)
  await settled()
  assert.deepEqual([done.length, sent.length], [2, length])
})

test('an exit whose answer was lost is settled before the character could enter again', async t => {
  for (const [name, status, result, after] of [
    ['it happened', 'accepted', { kind: 'safe-logout' }, { kind: 'ended', reason: 'asleep' }],
    ['it did not', 'rejected', undefined, { kind: 'connecting', returning: true }],
  ] as const) await t.test(name, async t => {
    const { connection, latest, pass } = await play(t)
    const intent = { kind: 'confirm-logout', confirmationId: 'c' } as const
    const answer = connection.request(intent, 'bye')
    latest().end(1006)
    await pass(500)
    latest().say({ kind: 'connected', connectionId: 'c2' })
    await settled()
    assert.deepEqual(latest().sent.map(({ intent, operationId }) => [intent, operationId]), [[intent, 'bye']])
    await latest().answer(status, result)
    assert.equal((await answer).status, status)
    assert.deepEqual(connection.status, after)
    assert.equal(latest().sent.at(-1)!.intent.kind, status === 'accepted' ? 'confirm-logout' : 'enter')
  })
})

test('an operation is named in the latest window, and a limit does not settle an exit that may have happened', async t => {
  const { connection, latest, pass } = await open(t)
  latest().say({ kind: 'connected', connectionId: 'c1' })
  latest().say({ kind: 'window', window: 'w21:one:proof' })
  await latest().answer('accepted', { kind: 'reconnected', frame: {} })
  latest().world(100)
  assert.match(connection.newOperationId(), /^w21:one:proof:[0-9a-f-]{36}$/)
  latest().say({ kind: 'window', window: 'w21:two:proof' })
  assert.match(connection.newOperationId(), /^w21:two:proof:/)

  const left = connection.leave(), { operationId } = latest().sent.at(-1)!
  latest().end(1006)
  await pass(500)
  latest().say({ kind: 'connected', connectionId: 'c2' })
  latest().say({ kind: 'window', window: 'w21:three:proof' })
  await settled()
  await latest().answer('limited')
  assert.deepEqual(latest().sent.map(sent => sent.operationId), [operationId])
  await pass(2000)
  assert.deepEqual(latest().sent.map(sent => sent.operationId), [operationId, operationId])
  await latest().answer('accepted', { kind: 'left' })
  assert.equal((await left).status, 'accepted')
  assert.deepEqual(connection.status, { kind: 'ended', reason: 'left' })
})

test('a character that leaves is not entered again, and dies without a pod', async t => {
  const { connection, latest } = await play(t)
  assert.deepEqual(connection.binding, { podId: null })
  const leaving = connection.leave()
  latest().world(200, null)
  assert.equal(latest().sent.at(-1)!.intent.kind, 'leave')
  await latest().answer('accepted', { kind: 'terminal', outcome: { cause: 'unsafe-logout' } })
  assert.equal((await leaving).status, 'accepted')
  assert.deepEqual(connection.status, { kind: 'no-character', cause: 'unsafe-logout' })
})

test('the page remembers its transfer code, what it accepted and the pod it moved to', async t => {
  const { connection, latest, pass } = await play(t)
  const ask = async (intent: Parameters<typeof connection.request>[0], result: Record<string, unknown>) => {
    const answer = connection.request(intent, 'op')
    await latest().answer('accepted', result)
    await answer
    return connection.binding
  }
  const expiresAt = '2026-01-01T00:00:00.000Z'
  assert.deepEqual(await ask({ kind: 'issue-transfer-code' }, { kind: 'transfer-code', code: 'AbCd1234', expiresAt }), { podId: null, code: { text: 'AbCd1234', expiresAt } })
  // A repeated request never tells the code again, and the earlier one is void.
  assert.deepEqual(await ask({ kind: 'issue-transfer-code' }, { kind: 'transfer-code', code: null, expiresAt }), { podId: null })
  assert.deepEqual(await ask({ kind: 'review-transfer', proposalId: 'p', decision: 'approve' }, { kind: 'approved' }), { podId: null, approvedId: 'p' })
  assert.deepEqual(await ask({ kind: 'commit-transfer', proposalId: 'p' }, { kind: 'transferred', podId: 'pod-2' }), { podId: 'pod-2' })
  latest().end(1006)
  await pass(500)
  latest().say({ kind: 'connected', connectionId: 'c2' })
  await latest().answer('accepted', { kind: 'reconnected', podId: null })
  assert.deepEqual(connection.binding, { podId: null })
})
