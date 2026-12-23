const assert = require('node:assert/strict')
const { test } = require('node:test')
const { captureOnline, emptyWorld, lifecycleScope, restoreOnline, stepOnline } = require('../../dist/online/region-state')

const frame = { version: 1, kind: 'planet-fixed', regionId: 'zone', supportId: 'planet', position: [1, 2, 3] }
const avatar = { runId: 'run', accountId: 'account', actorId: 'actor', sessionId: 'session', connectionId: 'socket',
  presenceRevision: 0, fence: 3, frame }
const world = value => ({ ...emptyWorld, avatars: { run: { ...avatar, ...value } } })
const tick = value => ({ regionId: 'zone', tick: String(value), fence: 3 })
const command = value => ({ sequence: '1', entities: [lifecycleScope], command: value })
const kinds = step => step.effects.map(effect => effect.payload.request.kind)

test('lifecycle requests settle one at a time in admission order, with due expiry first', () => {
  const lost = command({ kind: 'lost', connectionId: 'socket' })
  const intent = command({ kind: 'intent', token: 'a', accountId: 'account', intent: { kind: 'leave' } })
  const held = stepOnline(world(), tick(1), [intent, lost], new Set([lifecycleScope]))
  assert.deepEqual(held.effects, [])
  const first = stepOnline(held.state, tick(2), [], new Set())
  assert.deepEqual(kinds(first), ['intent'])
  assert.deepEqual(kinds(stepOnline(first.state, tick(3), [], new Set())), ['disconnect'])

  const waiting = world({ grace: { expiresAtTick: '10' } })
  assert.deepEqual(kinds(stepOnline(waiting, tick(9), [lost], new Set())), [])
  const due = stepOnline(waiting, tick(10), [intent], new Set())
  assert.deepEqual(kinds(due), ['expire'])
  assert.equal(due.state.queue.length, 1)
})

test('an outage or a new owner withdraws an avatar without starting or expiring grace', () => {
  const outage = stepOnline(world(), tick(1), [command({ kind: 'outage', connectionId: 'socket' })], new Set())
  assert.deepEqual(outage.effects, [])
  assert.notEqual(outage.state.avatars.run.fence, 3)
  assert.deepEqual(kinds(stepOnline(outage.state, tick(2), [command({ kind: 'lost', connectionId: 'socket' })], new Set())), [])
  assert.deepEqual(kinds(stepOnline(world({ fence: 2, grace: { expiresAtTick: '10' } }), tick(99), [], new Set())), [])
  assert.deepEqual(kinds(stepOnline(world(), tick(1), [command({ kind: 'lost', connectionId: 'older' })], new Set())), [])
})

test('the region codec round-trips physical state and refuses unknown versions', () => {
  const state = { ...world({ grace: { expiresAtTick: '10' } }), ships: { scout: { shipId: 'scout', frame } } }
  const chunks = captureOnline(state)
  assert.deepEqual(restoreOnline(chunks), state)
  const payload = Buffer.from(JSON.stringify({ version: 2, entries: [] })).toString('base64')
  assert.throws(() => restoreOnline(chunks.map(chunk => ({ ...chunk, payload }))), /Unsupported/)
})
