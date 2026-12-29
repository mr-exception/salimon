const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { test } = require('node:test')
const { liveAccess } = require('../dist/sessions/live-access.js')

/** A database whose answers and change feed the test decides. */
function world(t, { revalidateMs = 60_000, timeoutMs = 200 } = {}) {
  let time = 1_000_000, events, holds, heard = 0
  const reads = [], facts = new Map(), state = { pending: undefined, failing: false, restarts: 0 }
  const live = liveAccess({ clock: { now: () => new Date(time) }, revalidateMs, timeoutMs,
    listen(listener) { holds = listener; return () => { holds = undefined } },
    source: {
      async read(keys) {
        reads.push(keys.map(({ sessionId }) => sessionId))
        if (state.failing) throw Error('no database')
        const answers = keys.map(({ sessionId }) => facts.get(sessionId) ?? { allowed: false })
        await state.pending?.promise
        return answers
      },
      watch(value) { events = value; return { heardMsAgo: () => heard, restart() { state.restarts++ }, async close() {} } },
    } })
  t.after(() => live.close())
  events.opened()
  const allow = (sessionId, until = Infinity) => facts.set(sessionId, { allowed: true, until })
  const open = (sessionId, accountId = 'account-' + sessionId, expiresAt = Infinity) => live.open({ sessionId, accountId, expiresAt })
  return { live, reads, facts, state, allow, open, events, holds: () => holds, silent: ms => { heard = ms }, pass: ms => { time += ms } }
}

test('one reading serves until something changes, and connections share it', async t => {
  const { reads, allow, open, live } = world(t)
  for (const name of ['a', 'b', 'c']) allow(name)
  const grants = await Promise.all(['a', 'b', 'c'].map(name => open(name)))
  assert.deepEqual(reads, [['a', 'b', 'c']])
  for (let snapshot = 0; snapshot < 1000; snapshot++) for (const grant of grants) assert.equal(grant.access(), 'allowed')
  assert.equal(reads.length, 1)
  assert.equal(await open('nobody'), null)
  assert.equal(live.size(), 3)
  for (const grant of grants) grant.release()
  assert.equal(live.size(), 0)
  assert.equal(grants[0].access(), 'denied')
})

test('a batch reads every connection once an interval', async t => {
  const { reads, allow, open } = world(t, { revalidateMs: 40 })
  allow('a'); allow('b')
  await Promise.all([open('a'), open('b')])
  await delay(230)
  assert.ok(reads.length >= 3 && reads.length <= 7, String(reads.length))
  assert.ok(reads.every(keys => keys.length === 2))
})

test('a local change holds the access from before its commit until a later reading', async t => {
  const { state, facts, allow, open, holds, reads } = world(t)
  allow('a'); allow('b')
  const [grant, other] = [await open('a'), await open('b')]
  holds().hold('account-a')
  holds().hold('account-a')
  assert.equal(grant.access(), 'uncertain')
  assert.equal(other.access(), 'allowed')
  const settled = grant.settled()
  holds().release('account-a')
  await delay(5)
  assert.equal(grant.access(), 'uncertain')
  // The transaction changed nothing or failed, so the access comes back.
  holds().release('account-a')
  assert.equal(grant.access(), 'uncertain')
  await settled
  assert.equal(grant.access(), 'allowed')

  let told = 0
  grant.onDenied(() => told++)
  state.pending = Promise.withResolvers()
  holds().hold('account-a')
  holds().release('account-a')
  await delay(5)
  // This reading began before the next change, so it proves nothing. Only a later one does.
  const count = reads.length
  holds().hold('account-a')
  facts.set('a', { allowed: false })
  state.pending.resolve()
  await delay(5)
  assert.equal(grant.access(), 'uncertain')
  holds().release('account-a')
  await until(() => grant.access() === 'denied')
  assert.ok(reads.length > count)
  assert.equal(told, 1)
  assert.equal(other.access(), 'allowed')
})

test('a connection that opens during a change learns its result', async t => {
  const { facts, allow, open, holds } = world(t)
  allow('a')
  holds().hold('account-a')
  const opening = open('a')
  await delay(20)
  facts.set('a', { allowed: false })
  holds().release('account-a')
  assert.equal(await opening, null)
})

test('an external event during the first reading is not lost', async t => {
  const { facts, allow, open, events, state } = world(t)
  allow('a')
  state.pending = Promise.withResolvers()
  const opening = open('a')
  await delay(5)
  facts.set('a', { allowed: false })
  events.changed('a')
  state.pending.resolve()
  assert.equal(await opening, null)
})

test('a lost feed and a failed reading take the access away until a fresh answer', async t => {
  const { allow, open, events, state, silent } = world(t, { revalidateMs: 50 })
  allow('a')
  const grant = await open('a')
  events.lost(Error('gone'))
  assert.equal(grant.access(), 'uncertain')
  await delay(120)
  assert.equal(grant.access(), 'uncertain')
  await assert.rejects(open('a'))
  events.opened()
  await grant.settled()
  assert.equal(grant.access(), 'allowed')

  state.failing = true
  await until(() => grant.access() === 'uncertain')
  await assert.rejects(open('a'))
  state.failing = false
  await grant.settled()
  assert.equal(grant.access(), 'allowed')

  // A feed that says nothing for too long is no proof either, and it is opened again.
  silent(10_000)
  assert.equal(grant.access(), 'uncertain')
  await until(() => state.restarts > 0)
})

test('an overdue reading ends the trust', async t => {
  const { allow, open, state } = world(t, { revalidateMs: 30, timeoutMs: 60 })
  allow('a')
  const grant = await open('a')
  state.pending = Promise.withResolvers()
  await until(() => grant.access() === 'uncertain')
  state.pending.resolve()
  state.pending = undefined
  await grant.settled()
  assert.equal(grant.access(), 'allowed')
})

test('time ends access between two readings, and a reading never extends a token', async t => {
  const { allow, facts, open, pass, reads } = world(t)
  allow('token'); allow('session', 1_010_000); allow('extended', 1_010_000)
  const token = await open('token', 'x', 1_005_000), session = await open('session'), extended = await open('extended')
  pass(5_000)
  assert.equal(token.access(), 'denied')
  assert.equal(await open('token', 'x', 1_005_000), null)
  assert.equal(session.access(), 'allowed')
  pass(5_000)
  assert.equal(session.access(), 'uncertain')
  facts.set('session', { allowed: false })
  allow('extended', 1_020_000)
  const before = reads.length
  await Promise.all([session.settled(), extended.settled()])
  assert.equal(reads.length, before + 1)
  assert.equal(session.access(), 'denied')
  assert.equal(extended.access(), 'allowed')
})

async function until(check) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return
    await delay(5)
  }
  assert.fail('The access did not settle')
}
