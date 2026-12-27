import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as settle } from 'node:timers/promises'
import { decodeGameplayCommand, decodeGameplayMessage, encodeGameplayMessage, gameplayVersion, type GameplayMessage, type VisibleSnapshot } from '../../core/src/gameplay-network/protocol.ts'
import { conditionsOf } from './online/condition.ts'
import { OnlineConnection } from './online/connection.ts'
import { ShipRequests } from './online/shipRequests.ts'
import { onlineCatalog } from './online/world.ts'
import { SampleServer } from '../tests/online-panels/sampleServer.ts'

type Self = NonNullable<VisibleSnapshot['self']>
const snapshot = (self: Partial<Self>) => ({ version: gameplayVersion, kind: 'snapshot', tick: '1', catalogRevision: onlineCatalog.revision,
  entities: [{ id: 'me', kind: 'character', revision: '0', posture: 'standing', position: { frameId: onlineCatalog.groundFrame, cells: ['0', '0', '0'], offsets: ['0', '2741085', '40'] } }],
  self: { characterId: 'me', lastProcessedInputSequence: '0', ...self } }) as GameplayMessage

test('the codec knows the pod in reach, and the answers to both warnings about a sleeper', () => {
  for (const state of ['own', 'foreign', 'occupied', 'broken'] as const) {
    assert.doesNotThrow(() => decodeGameplayMessage(JSON.stringify(snapshot({ podId: 'pod-1', pod: { id: 'pod-2', state } }))))
    assert.doesNotThrow(() => decodeGameplayMessage(JSON.stringify(snapshot({ pod: { id: 'pod-2', state, assigned: true } }))))
  }
  // Whose pod it is stays with Core.
  for (const self of [{ podId: null }, { pod: { id: 'pod-2' } }, { pod: { id: 'pod-2', state: 'free' } }, { pod: { id: 'pod-2', state: 'foreign', runId: 'run-1' } },
    { pod: { id: 'pod-2', state: 'foreign', assigned: 'run-1' } }, { pod: { id: 'pod-2', state: 'foreign', assigned: false } }]) {
    assert.throws(() => decodeGameplayMessage(JSON.stringify(snapshot(self as Partial<Self>))), /Invalid/)
  }
  const command = (intent: object) => JSON.stringify({ version: gameplayVersion, kind: 'command', sequence: '1', operationId: 'claim-1', intent })
  for (const intent of [{ kind: 'confirm-claim', podId: 'pod-2', confirmationId: 'c' }, { kind: 'cancel-claim', confirmationId: 'c' },
    { kind: 'unassign-pod', podId: 'pod-2' }, { kind: 'confirm-unassign', podId: 'pod-2', confirmationId: 'c' }, { kind: 'cancel-unassign', confirmationId: 'c' }]) {
    assert.deepEqual(decodeGameplayCommand(command(intent)).intent, intent)
  }
  for (const intent of [{ kind: 'confirm-claim', podId: 'pod-2' }, { kind: 'cancel-claim' }, { kind: 'unassign-pod' }, { kind: 'unassign-pod', podId: 'pod-2', runId: 'run-1' }, { kind: 'confirm-unassign', podId: 'pod-2' }]) assert.throws(() => decodeGameplayCommand(command(intent)), /Invalid/)
})

test('the page learns from snapshots that its pod changed, and forgets what it accepted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const settled = () => new Promise(resolve => setImmediate(resolve))
  const socket = { sent: [] as { sequence: string; operationId?: string }[], close() {}, onopen: null, onerror: null, onclose: null, onmessage: null as ((event: MessageEvent) => void) | null,
    send(text: string) { this.sent.push(JSON.parse(text)) },
    say(message: object) { this.onmessage!({ data: encodeGameplayMessage({ version: gameplayVersion, ...message } as GameplayMessage) } as MessageEvent) } }
  const answer = async (result: object) => {
    const { sequence, operationId } = socket.sent.at(-1)!
    socket.say({ kind: 'receipt', sequence, status: 'accepted', ...(operationId && { operationId }), result })
    await settled()
  }
  const connection = new OnlineConnection({ origin: 'https://core.example.invalid', session: async () => 'eligible', open: () => socket })
  t.after(() => connection.close())
  connection.connect()
  await settled()
  socket.say({ kind: 'connected', connectionId: 'c1' })
  await answer({ kind: 'reconnected', podId: 'pod-1' })
  socket.say(snapshot({ podId: 'pod-1' }))
  const expiresAt = '2026-01-01T00:00:00.000Z', code = { text: 'AbCd1234', expiresAt }
  for (const [intent, result] of [[{ kind: 'issue-transfer-code' }, { kind: 'transfer-code', code: code.text, expiresAt }],
    [{ kind: 'review-transfer', proposalId: 'p', decision: 'approve' }, { kind: 'approved' }]] as const) {
    const asked = connection.request(intent, 'op')
    await answer(result)
    await asked
  }
  socket.say(snapshot({ podId: 'pod-1' }))
  assert.deepEqual(connection.binding, { podId: 'pod-1', code, approvedId: 'p' })
  socket.say(snapshot({}))
  assert.deepEqual(connection.binding, { podId: null, code })
  socket.say(snapshot({ podId: 'pod-2' }))
  assert.deepEqual(connection.binding, { podId: 'pod-2', code })
})

test('a claim that would kill someone is reported as undecided, and one that succeeds waits for the pod', async () => {
  const server = new SampleServer(), requests = new ShipRequests(server)
  server.fatigue = 0
  server.publish()
  server.told = [{ kind: 'confirm-claim', podId: 'pod-2', confirmationId: 'c' }, { kind: 'in-pod', podId: 'pod-2', claimed: true }]
  requests.send({ kind: 'interact', action: 'enter-pod', targetId: 'pod-2' }, 'It is yours.')
  await settle(5)
  assert.deepEqual([requests.state().phase, requests.state().message], ['done', 'Nothing has changed yet. Read the warning first.'])
  // An exhausted character needs a pod most of all.
  requests.send({ kind: 'confirm-claim', podId: 'pod-2', confirmationId: 'c' }, 'It is yours.')
  await settle(5)
  assert.equal(requests.state().phase, 'waiting')
  server.scout = { ...server.scout, posture: 'in-pod' }
  server.publish()
  assert.deepEqual([requests.state().phase, requests.state().message], ['done', 'It is yours.'])
})

test('a character without a pod is told so, once', () => {
  const vitals = { health: 200, hunger: 1, fatigue: 1 }, self = { characterId: 'me', lastProcessedInputSequence: '0', vitals }
  assert.deepEqual(conditionsOf({ ...self, podId: 'pod-1' }), [])
  // Advisories do not repeat their sound.
  assert.deepEqual(conditionsOf(self).map(({ id, level }) => [id, level]), [['no-pod', 'advisory']])
})
