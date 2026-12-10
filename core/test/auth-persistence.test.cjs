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

  await t.test('atomic counters isolate account, identifier, IP and action and reset at explicit expiry', async () => {
    const decisions = await Promise.all(Array.from({ length: 10 }, () => abuse.take('login', 'account', 'fixture')))
    assert.equal(decisions.filter(decision => decision.allowed).length, 5)
    assert.ok(Math.max(...decisions.map(result => result.delayMs)) > 1000)
    assert.equal((await abuse.take('login', 'identifier', 'fixture')).allowed, true)
    assert.equal((await abuse.take('login', 'ip', '192.0.2.1')).allowed, true)
    assert.equal((await abuse.take('reset', 'account', 'fixture')).allowed, true)
    now = decisions[0].expiresAt
    assert.equal((await abuse.take('login', 'account', 'fixture')).allowed, true)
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
