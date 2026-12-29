const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeUsername, normalizeEmail, accountEligibility, verificationDeadline, isUnexpired } = require('../dist/accounts/lifecycle')

test('identity keys normalize casing without rewriting provider aliases', () => {
  assert.equal(normalizeUsername('Scout_1'), 'scout_1')
  assert.throws(() => normalizeUsername('ADMIN'))
  assert.throws(() => normalizeUsername(' Scout'))
  assert.equal(normalizeEmail(' Scout+tag@EXAMPLE.test '), 'scout+tag@example.test')
  assert.throws(() => normalizeEmail('not-an-address'))
})

test('verification and eligibility use the UTC deadline even without cleanup', () => {
  const start = new Date('2026-12-09T12:00:00Z')
  const deadline = verificationDeadline(start)
  assert.equal(deadline.toISOString(), '2026-12-16T12:00:00.000Z')
  const active = { status: 'active', verificationDeadline: deadline }
  assert.deepEqual(accountEligibility(active, new Date(+deadline - 1)), { accountAccess: true, gameplayAccess: true })
  assert.deepEqual(accountEligibility(active, deadline), { accountAccess: false, gameplayAccess: false })
  assert.deepEqual(accountEligibility({ ...active, emailVerifiedAt: deadline }, deadline), { accountAccess: true, gameplayAccess: true })
  for (const status of ['suspended', 'deleted']) {
    assert.deepEqual(accountEligibility({ ...active, status, emailVerifiedAt: start }, start), { accountAccess: false, gameplayAccess: false })
  }
  assert.equal(isUnexpired(deadline, deadline), false)
})
