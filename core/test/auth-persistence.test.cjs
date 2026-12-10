const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID, randomBytes } = require('node:crypto')
const { MongoClient } = require('mongodb')
const { openAccountRepository } = require('../dist/accounts/repository')
const { actionTokens } = require('../dist/auth/tokens')
const { authAbuse } = require('../dist/auth/abuse')
const { turnstileValidator } = require('../dist/auth/turnstile')

test('authentication foundations on a real replica set', async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_auth_test_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase })
  t.after(async () => {
    try {
      await repository.close()
      await client.db(mongodbDatabase).dropDatabase()
    } finally { await client.close() }
  })
  await repository.applyIndexes()
  await repository.applyIndexes()
  let now = new Date()
  const clock = { now: () => now }
  const tokens = actionTokens(repository.models, clock)
  const abuse = authAbuse(repository.models, randomBytes(32), clock)
  const binding = { purpose: 'reset', accountId: randomUUID(), addressKey: 'fixture@example.test' }

  await t.test('replacement, bound consumption and concurrent replay', async () => {
    const competing = await Promise.all(Array.from({ length: 4 }, () => tokens.issue(binding)))
    const current = await repository.models.tokens.findOne({ purpose: binding.purpose, accountId: binding.accountId }).lean()
    const valid = competing.find(candidate => candidate.tokenHash === current.tokenHash)
    assert.ok(valid)
    await assert.rejects(repository.transaction(async session => {
      assert.equal(await tokens.consume(valid.token, binding, session), true)
      throw new Error('fixture rollback')
    }), /fixture rollback/)
    assert.equal(await tokens.consume(valid.token, binding), true)
    const first = await tokens.issue(binding)
    const second = await tokens.issue(binding)
    assert.equal(await tokens.consume(first.token, binding), false)
    assert.equal(await tokens.consume(second.token, { ...binding, addressKey: 'other@example.test' }), false)
    assert.equal(await tokens.consume(second.token, { ...binding, purpose: 'verification' }), false)
    assert.equal(await tokens.consume(second.token, { ...binding, accountId: randomUUID() }), false)
    const stored = await repository.models.tokens.findOne({ tokenHash: second.tokenHash }).lean()
    assert.ok(stored)
    assert.ok(!JSON.stringify(stored).includes(second.token))
    assert.deepEqual((await Promise.all(Array.from({ length: 8 }, () => tokens.consume(second.token, binding)))).sort(),
      [false, false, false, false, false, false, false, true])
    const expired = await tokens.issue(binding)
    now = expired.expiresAt
    assert.equal(await tokens.consume(expired.token, binding), false)
    assert.ok(await repository.models.tokens.exists({ tokenHash: expired.tokenHash }))
  })

  await t.test('failed-account login delay allows one admission at eligibility without extending blocked requests', async () => {
    const take = () => abuse.take('login', 'account', 'fixture')
    const compete = () => Promise.all(Array.from({ length: 10 }, take))
    const initial = await compete()
    assert.equal(initial.filter(decision => decision.allowed).length, 5)
    assert.deepEqual(new Set(initial.filter(decision => !decision.allowed).map(decision => decision.delayMs)), new Set([1000]))

    // Calls while blocked may neither extend the deadline nor escalate it.
    now = new Date(+now + 999)
    const early = await compete()
    assert.ok(early.every(decision => !decision.allowed && decision.delayMs === 1))
    now = new Date(+now + 1)
    const eligible = await compete()
    assert.equal(eligible.filter(decision => decision.allowed).length, 1)
    assert.ok(eligible.filter(decision => !decision.allowed).every(decision => decision.delayMs === 2000))

    for (const [wait, nextDelay] of [[2000, 4000], [4000, 8000], [8000, 16000], [16000, 32000],
      [32000, 60000], [60000, 60000]]) {
      now = new Date(+now + wait)
      assert.equal((await take()).allowed, true)
      const delayed = await take()
      assert.equal(delayed.allowed, false)
      assert.equal(delayed.delayMs, nextDelay)
    }

    now = new Date(+initial[0].expiresAt - 1)
    assert.equal((await take()).allowed, true)
    assert.equal((await take()).delayMs, 1)
    now = initial[0].expiresAt
    assert.equal((await compete()).filter(decision => decision.allowed).length, 5)
  })

  await t.test('other scopes and actions keep isolated hard limits and audit retention', async () => {
    for (const [action, scope, value, cap] of [
      ['login', 'identifier', 'fixture', 5], ['login', 'ip', '192.0.2.1', 5], ['reset', 'account', 'fixture', 3],
    ]) {
      const decisions = await Promise.all(Array.from({ length: 10 }, () => abuse.take(action, scope, value)))
      assert.equal(decisions.filter(decision => decision.allowed).length, cap)
      assert.ok(decisions.every(decision => decision.delayMs === 0))
    }
    now = new Date(+now + 60_000)
    assert.equal((await abuse.take('login', 'identifier', 'fixture')).allowed, false)
    assert.equal((await abuse.take('login', 'identifier', 'other')).allowed, true)
    await abuse.audit('login_failed', binding.accountId)
    assert.equal((await repository.models.events.findOne().lean()).kind, 'login_failed')
    assert.equal((await repository.models.events.listIndexes())
      .find(index => index.name === 'v1_audit_cleanup').expireAfterSeconds, 90 * 86400)
  })

  await t.test('simultaneous valid mock CAPTCHA responses admit once', async () => {
    const validate = turnstileValidator(async () => ({
      success: true, hostname: 'fixture.example.test', action: 'register', challenge_ts: now.toISOString(),
    }), abuse.claimCaptcha, 'fixture.example.test', clock)
    const results = await Promise.all(Array.from({ length: 8 }, () => validate('synthetic-captcha', 'register')))
    assert.equal(results.filter(Boolean).length, 1)
    assert.equal(await validate('synthetic-captcha', 'register'), false)
  })
})
