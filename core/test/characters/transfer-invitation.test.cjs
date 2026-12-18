const assert = require('node:assert/strict')
const { test } = require('node:test')
const { gameplayCommand, gameplayRuns } = require('../../dist/characters/presence.js')
const { party, setupTransfer } = require('./transfer-invitation-fixture.cjs')

const invite = (service, id = 'issue') => service.generate(party('a', id), 'run-a', 0)
const submit = (service, code, id = 'submit', pod = 'pod-b') =>
  service.submit(party('b', id), 'run-b', pod, code, 0)
const review = (service, request, decision, id) => service.review(party('a', id), request, decision)

test('stores only verifier, discloses a code once, enforces one-hour expiry and revocation', async t => {
  const { db, invitations: service, advance, newInvitations } = await setupTransfer(t)
  const issued = await invite(service)
  assert.match(issued.code, /^[A-Za-z0-9]{8}$/)
  assert.equal((await invite(newInvitations())).code, null)
  const row = await db.collection('transfer_invitations').findOne({ _id: 'run-a' })
  assert.match(row.verifier, /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(row).includes(issued.code))
  assert.ok(!JSON.stringify(await db.collection('character_operation_receipts').find().toArray()).includes(issued.code))
  const fresh = await invite(service, 'replace')
  assert.equal((await submit(service, issued.code, 'old-code')).kind, 'unavailable')
  advance(60 * 60 * 1000)
  assert.equal((await submit(service, fresh.code, 'expired')).kind, 'unavailable')
  const latest = await invite(service, 'latest')
  assert.equal((await service.revoke(party('a', 'revoke'), 'run-a')).revoked, true)
  assert.equal((await submit(service, latest.code, 'revoked')).kind, 'unavailable')
})

test('approval prompt redacts destination, rejects other characters, and leaves binding and inventory unchanged', async t => {
  const { db, invitations: service, advance } = await setupTransfer(t)
  const { code } = await invite(service)
  const before = await db.collection('characters').find().sort({ _id: 1 }).toArray()
  const first = await submit(service, code)
  assert.equal(first.kind, 'pending')
  await assert.rejects(service.review(party('b', 'wrong-char'), first.request, 'approve'), /authority changed/)
  const prompt = await review(service, first.request, 'read', 'prompt')
  assert.deepEqual(Object.keys(prompt).sort(), ['expiresAt', 'hostName', 'kind', 'proposalId', 'shipName', 'warning'])
  assert.match(prompt.warning, /suit, tools and installed modules/)
  assert.equal(prompt.hostName, 'Host')
  assert.equal(prompt.shipName, 'Scout')
  assert.equal((await review(service, first.request, 'reject', 'reject')).kind, 'rejected')
  const second = await submit(service, code, 'reuse-after-rejection')
  advance(60_000)
  assert.equal((await review(service, second.request, 'approve', 'expired-approval')).kind, 'unavailable')
  const [a, b] = await Promise.all([submit(service, code, 'race-a'), submit(service, code, 'race-b')])
  const winner = a.kind === 'pending' ? a : b
  assert.deepEqual([a.kind, b.kind].sort(), ['pending', 'unavailable'])
  assert.equal((await review(service, winner.request, 'approve', 'approve')).kind, 'approved')
  assert.equal((await review(service, winner.request, 'approve', 'approve-again')).kind, 'unavailable')
  assert.deepEqual(await db.collection('characters').find().sort({ _id: 1 }).toArray(), before)
  assert.equal(await db.collection('spawn_bindings').countDocuments({ active: true }), 1)
  assert.equal(await db.collection('character_loot_outcomes').countDocuments(), 0)
  assert.equal((await db.collection('transfer_invitations').findOne({ _id: 'run-a' })).status, 'issued')
})

test('failed guesses are bounded and access, combat, and active B1 sessions are mandatory', async t => {
  const { db, invitations: service, advance, flags } = await setupTransfer(t)
  const { code } = await invite(service)
  for (let n = 0; n < 5; n++) assert.equal((await submit(service, '!', 'guess-' + n)).kind, 'unavailable')
  assert.equal((await submit(service, code, 'throttled')).kind, 'rate-limited')
  advance(60_000)
  flags.physical = 'run-b'
  assert.equal((await submit(service, code, 'occupied')).kind, 'unavailable')
  flags.physical = null
  flags.combat = 'run-a'
  assert.equal((await submit(service, code, 'combat')).kind, 'unavailable')
  flags.combat = null
  flags.damage = '401'
  assert.equal((await submit(service, code, 'recent-damage')).kind, 'unavailable')
  flags.damage = '400'
  assert.equal((await submit(service, code, 'damage-boundary')).kind, 'pending')
  await db.collection('sessions').updateOne({ _id: 'active-b' }, { $set: { revokedAt: new Date() } })
  await assert.rejects(submit(service, code, 'revoked-session'), /not authorized/)
})

test('offline occupant confirmation must be explicit, fresh, and consumed only with transfer work', async t => {
  const { db, owners, clock, invitations: service, flags, seed } = await setupTransfer(t)
  await seed('c', { offline: true })
  const { code } = await invite(service)
  const first = await submit(service, code, 'first', 'pod-c')
  assert.equal(first.offlineDeath, 'run-c')
  assert.throws(() => service.confirmOfflineDeath(party('b', 'nonaffirmative'), first.request, 'run-c', false),
    /Affirmative/)
  flags.accessRevision++
  assert.equal((await service.confirmOfflineDeath(party('b', 'stale'), first.request, 'run-c', true)).kind, 'unavailable')
  const fresh = await submit(service, code, 'fresh', 'pod-c')
  assert.equal((await review(service, fresh.request, 'approve', 'approve')).kind, 'approved')
  const attempt = (id, work) => {
    const context = party('a', id)
    return gameplayRuns(db, owners, context, clock).execute(gameplayCommand(context, { kind: 'test-approval-seam' }),
      records => service.withApproval(records, context, fresh.request, work))
  }
  await assert.rejects(attempt('unfinished', async () => ({})), /Approved transfer unavailable/)
  assert.equal((await service.confirmOfflineDeath(party('b', 'confirm'), fresh.request, 'run-c', true)).kind, 'confirmed')
  await assert.rejects(attempt('rollback', async () => { throw Error('Injected failure') }), /Injected failure/)
  assert.equal((await db.collection('transfer_invitations').findOne({ _id: 'run-a' })).status, 'issued')
  assert.deepEqual(await attempt('consume', async target => ({ podId: target.pod._id })), { podId: 'pod-c' })
  assert.equal((await db.collection('transfer_invitations').findOne({ _id: 'run-a' })).status, 'consumed')
  await assert.rejects(attempt('reuse', async () => ({})), /Approved transfer unavailable/)
})

test('a clear pod can be proposed when its assigned character is online elsewhere', async t => {
  const { db, invitations: service, seed, flags } = await setupTransfer(t)
  await seed('c')
  const { code } = await invite(service)
  flags.physical = 'run-c'
  assert.equal((await submit(service, code, 'occupied', 'pod-c')).kind, 'unavailable')
  flags.physical = null
  const clear = await submit(service, code, 'clear', 'pod-c')
  assert.equal(clear.kind, 'pending')
  assert.equal(clear.offlineDeath, null)
  assert.equal((await review(service, clear.request, 'approve', 'approve-clear')).kind, 'approved')
  assert.equal(await db.collection('spawn_bindings').countDocuments({ runId: 'run-c', podId: 'pod-c', active: true }), 1)
  assert.equal(await db.collection('character_terminal_outcomes').countDocuments(), 0)
})
