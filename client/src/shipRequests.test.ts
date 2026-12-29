import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SampleServer, settle } from '../tests/online-panels/sampleServer.ts'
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
  await settle()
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
    await settle()
    assert.equal(requests.state().phase, 'unanswered')
    assert.match(requests.state().blocked!, /Connection lost/)
    assert.equal(stored(server), before)
    requests.clear()
    requests.retry()
    assert.equal(server.requests.length, 1)
    server.reconnect()
    await settle()
    assert.equal(requests.state().phase, 'done')
    assert.equal(stored(server), 1)
    assert.deepEqual(server.requests.map(({ operationId }) => operationId), ['operation-1', 'operation-1'])
  }
})

test('a limit refuses a new request, but leaves one open that may have happened', async () => {
  const { server, requests } = open()
  server.network = 'limit'
  requests.send(store(server), 'Stored.')
  await settle()
  assert.deepEqual([requests.state().phase, stored(server)], ['refused', 0])
  assert.match(requests.state().message, /too much in a short time/)
  server.network = 'lose'
  requests.send(store(server), 'Stored.')
  await settle()
  Object.assign(server, { network: 'limit', live: true })
  server.publish()
  await settle()
  assert.equal(server.requests.length, 3)
  assert.equal(requests.state().phase, 'unanswered')
  server.network = 'up'
  requests.retry()
  await settle()
  assert.deepEqual([requests.state().phase, stored(server)], ['done', 1])
})

test('a busy server keeps the request open until the player asks again', async () => {
  const { server, requests } = open()
  server.network = 'busy'
  requests.send(store(server), 'Stored.')
  await settle()
  assert.equal(requests.state().phase, 'unanswered')
  server.publish()
  assert.equal(server.requests.length, 1)
  server.network = 'up'
  requests.retry()
  await settle()
  assert.equal(requests.state().phase, 'done')
  assert.equal(stored(server), 1)
})

test('refusals change nothing and say when the contents changed first', async () => {
  const { server, requests } = open()
  requests.send(store(server, 9), 'Stored.')
  await settle()
  assert.match(requests.state().message, /Nothing changed/)
  const stale = store(server)
  server.shipRevision++
  server.publish()
  requests.send(stale, 'Stored.')
  await settle()
  assert.match(requests.state().message, /contents changed first/)
  requests.send(store(server), 'Stored.', 'This does not fit.')
  assert.equal(server.requests.length, 2)
  assert.deepEqual([requests.state().phase, requests.state().message, stored(server)], ['refused', 'This does not fit.', 0])
})

test('a request never carries over to another character', async () => {
  const { server, requests } = open()
  server.network = 'drop'
  requests.send(store(server), 'Stored.')
  await settle()
  server.characterId = 'run-2'
  server.reconnect()
  await settle()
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
  await settle()
  assert.equal(server.requests.length, 1)
  assert.match(requests.state().message, /door did not move/)
})

test('a door is not used again after a break, because the character may stand elsewhere', async () => {
  const { server, requests } = open()
  server.network = 'drop'
  requests.send({ kind: 'interact', action: 'close', targetId: 'scout-1:entry' }, '')
  await settle()
  assert.equal(requests.state().phase, 'unanswered')
  server.reconnect()
  await settle()
  assert.equal(server.requests.length, 1)
  assert.equal(requests.state().phase, 'idle')
})

test('a move is reported only when the character is seen where it went, and a polite no is a refusal', async () => {
  const { server, requests } = open()
  server.told = [{ kind: 'transferred', podId: 'pod-2' }, { kind: 'unavailable' }]
  requests.send({ kind: 'commit-transfer', proposalId: 'p' }, 'You moved.')
  await settle()
  server.publish()
  assert.equal(requests.state().phase, 'waiting')
  server.scout = { ...server.scout, posture: 'in-pod' }
  server.publish()
  assert.deepEqual([requests.state().phase, requests.state().message], ['done', 'You moved.'])
  requests.send({ kind: 'submit-transfer', podId: 'pod-2', code: 'AbCd1234' }, 'Offered.')
  await settle()
  assert.equal(requests.state().phase, 'refused')
  assert.match(requests.state().message, /pod was not offered/)
})

test('a trade request is done when the trade shows it, and a restart never leaves it waiting', async () => {
  const { server, requests } = open()
  server.partners = [{ id: 'run-2', direction: [1, 0] }]
  server.publish()
  server.told = [{ kind: 'trade-changed', tradeId: 'trade:9', tradeRevision: '0' }]
  requests.send({ kind: 'invite-trade', characterId: 'run-2' }, 'You asked.')
  await settle()
  assert.equal(requests.state().phase, 'waiting')
  // The trade began and ended before this page saw it.
  server.trading = { tradeEnd: { tradeId: 'trade:9', outcome: 'ended' } }
  server.publish()
  assert.equal(requests.state().phase, 'done')
  requests.send({ kind: 'invite-trade', characterId: 'run-2' }, 'You asked.')
  await settle()
  assert.deepEqual([requests.state().phase, server.self!.trade!.state], ['done', 'inviting'])
  const { tradeId } = server.self!.trade!
  server.told = [{ kind: 'trade-changed', tradeId, tradeRevision: '7' }]
  requests.send({ kind: 'accept-trade', tradeId }, 'You accepted.')
  await settle()
  assert.equal(requests.state().phase, 'waiting')
  // After a restart of Core there is no trade, and nothing that tells how it ended.
  server.disconnect()
  server.trading = {}
  server.reconnect()
  assert.equal(requests.state().phase, 'done')
  requests.send({ kind: 'confirm-trade', tradeId, tradeRevision: '7' }, 'You confirmed.')
  await settle()
  assert.match(requests.state().message, /You did not confirm/)
})
