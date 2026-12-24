import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as settle } from 'node:timers/promises'
import { SampleServer } from '../tests/online-panels/sampleServer.ts'
import type { PlayerIntent } from './online/panelServer.ts'
import { ShipRequests } from './online/shipRequests.ts'

const store = (server: SampleServer, count = 1): PlayerIntent => ({ kind: 'move-items', containerId: 'cargo:scout-1', direction: 'store', itemId: 'mineral', count,
  carriedRevision: server.self!.cargo!.revision, storedRevision: server.self!.storage![0]!.revision })
function open() {
  const server = new SampleServer({ items: { mineral: 3 } })
  let id = 0
  return { server, requests: new ShipRequests(server, () => `operation-${++id}`) }
}
const stored = ({ goods }: SampleServer) => goods.stores['cargo:scout-1']!.items!.mineral ?? 0

test('a request shows its result only after a snapshot holds it, and blocks others meanwhile', async () => {
  const { server, requests } = open()
  server.network = 'hold'
  requests.send(store(server), 'Stored.')
  requests.send(store(server), 'Never sent.')
  assert.equal(server.requests.length, 1)
  assert.equal(requests.state().phase, 'waiting')
  assert.equal(requests.state().self!.cargo!.items.mineral, 3)
  const seen: (number | undefined)[] = []
  requests.subscribe(() => { if (requests.state().phase === 'done') seen.push(requests.state().self!.cargo!.items.mineral) })
  server.release()
  await settle(5)
  assert.deepEqual(seen, [2])
  assert.deepEqual([requests.state().message, requests.state().blocked], ['Stored.', undefined])
  requests.clear()
  assert.equal(requests.state().phase, 'idle')
})

test('a lost answer is asked again with the same operation and settles once', async () => {
  for (const [network, before] of [['lose', 1], ['drop', 0]] as const) {
    const { server, requests } = open()
    server.network = network
    requests.send(store(server), 'Stored.')
    await settle(5)
    assert.equal(requests.state().phase, 'unanswered')
    assert.match(requests.state().blocked!, /Connection lost/)
    assert.equal(stored(server), before)
    requests.clear()
    requests.retry()
    assert.equal(server.requests.length, 1)
    server.reconnect()
    await settle(5)
    assert.equal(requests.state().phase, 'done')
    assert.equal(stored(server), 1)
    assert.deepEqual(server.requests.map(({ operationId }) => operationId), ['operation-1', 'operation-1'])
  }
})

test('a busy server keeps the request open until the player asks again', async () => {
  const { server, requests } = open()
  server.network = 'busy'
  requests.send(store(server), 'Stored.')
  await settle(5)
  assert.equal(requests.state().phase, 'unanswered')
  server.publish()
  assert.equal(server.requests.length, 1)
  server.network = 'up'
  requests.retry()
  await settle(5)
  assert.equal(requests.state().phase, 'done')
  assert.equal(stored(server), 1)
})

test('refusals change nothing and say when the contents changed first', async () => {
  const { server, requests } = open()
  requests.send(store(server, 9), 'Stored.')
  await settle(5)
  assert.match(requests.state().message, /Nothing changed/)
  const stale = store(server)
  server.shipRevision++
  server.publish()
  requests.send(stale, 'Stored.')
  await settle(5)
  assert.match(requests.state().message, /contents changed first/)
  requests.send(store(server), 'Stored.', 'This does not fit.')
  assert.equal(server.requests.length, 2)
  assert.deepEqual([requests.state().phase, requests.state().message, stored(server)], ['refused', 'This does not fit.', 0])
})

test('a request never carries over to another character', async () => {
  const { server, requests } = open()
  server.network = 'drop'
  requests.send(store(server), 'Stored.')
  await settle(5)
  server.characterId = 'run-2'
  server.reconnect()
  await settle(5)
  assert.equal(server.requests.length, 1)
  assert.match(requests.state().message, /another character/)
  server.fatigue = 0
  server.publish()
  assert.match(requests.state().blocked!, /exhausted/)
})

test('an exhausted character can still eat and use doors, but not work', async () => {
  const { server, requests } = open()
  server.fatigue = 0
  server.publish()
  const { blocked, closed } = requests.state()
  assert.match(blocked!, /exhausted/)
  assert.equal(closed, undefined)
  requests.send(store(server), 'Never sent.')
  requests.send({ kind: 'interact', action: 'gather', targetId: 'outcrop' }, '')
  assert.equal(server.requests.length, 0)
  requests.send({ kind: 'interact', action: 'open', targetId: 'scout-1:entry' }, '')
  await settle(5)
  assert.equal(server.requests.length, 1)
  assert.match(requests.state().message, /door did not move/)
})

test('a door is not used again after a break, because the character may stand elsewhere', async () => {
  const { server, requests } = open()
  server.network = 'drop'
  requests.send({ kind: 'interact', action: 'close', targetId: 'scout-1:entry' }, '')
  await settle(5)
  assert.equal(requests.state().phase, 'unanswered')
  server.reconnect()
  await settle(5)
  assert.equal(server.requests.length, 1)
  assert.equal(requests.state().phase, 'idle')
})

test('a move is reported only when the character is seen where it went, and a polite no is a refusal', async () => {
  const { server, requests } = open()
  server.told = [{ kind: 'transferred', podId: 'pod-2' }, { kind: 'unavailable' }]
  requests.send({ kind: 'commit-transfer', proposalId: 'p' }, 'You moved.')
  await settle(5)
  server.publish()
  assert.equal(requests.state().phase, 'waiting')
  server.scout = { ...server.scout, posture: 'in-pod' }
  server.publish()
  assert.deepEqual([requests.state().phase, requests.state().message], ['done', 'You moved.'])
  requests.send({ kind: 'submit-transfer', podId: 'pod-2', code: 'AbCd1234' }, 'Offered.')
  await settle(5)
  assert.equal(requests.state().phase, 'refused')
  assert.match(requests.state().message, /pod was not offered/)
})
