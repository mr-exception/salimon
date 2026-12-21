const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { MongoClient } = require('mongodb')
const { openAccountRepository } = require('../dist/accounts/repository')

test('account persistence on a real replica set', async t => {
  const mongodbUri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'
  const mongodbDatabase = 'salimon_accounts_test_' + randomUUID().replaceAll('-', '')
  let now = new Date()
  const client = new MongoClient(mongodbUri, { serverSelectionTimeoutMS: 3000 })
  t.after(async () => {
    try { await client.db(mongodbDatabase).dropDatabase() }
    finally { await client.close() }
  })
  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase }, { now: () => now })
  t.after(() => repository.close())
  const { models } = repository
  await repository.applyIndexes()
  await repository.applyIndexes()

  const save = (username, email, subject) => repository.transaction(async session => {
    const account = await repository.insertAccount({ username, email, termsVersion: 'v1', privacyVersion: 'v1' }, session)
    if (subject) await models.identities.create([{
      accountId: account.id, issuer: 'https://issuer.example.test', subject, createdAt: now,
    }], { session })
    return account
  })

  async function race(first, second) {
    const outcomes = await Promise.allSettled([save(...first), save(...second)])
    assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1)
    assert.equal(outcomes.find(outcome => outcome.status === 'rejected').reason.code, 11000)
  }

  await t.test('case-insensitive username and email constraints and issuer/subject are atomic under concurrent writes', async () => {
    await race(['ScoutOne', 'one@example.test'], ['sCOUTone', 'two@example.test'])
    await race(['ScoutTwo', 'same@example.test'], ['ScoutThree', 'SAME@example.test'])
    await race(['ScoutFour', 'four@example.test', 'same-subject'], ['ScoutFive', 'five@example.test', 'same-subject'])
    assert.equal(await models.accounts.countDocuments(), 3)
    assert.equal(await models.reservations.countDocuments(), 3)
    assert.equal(await models.identities.countDocuments(), 1)
    const identity = await models.identities.findOne().lean()
    assert.ok(await models.accounts.findById(identity.accountId))
  })

  await t.test('explicit rollback leaves neither reservation nor account, permanent reservation survives account removal', async () => {
    await assert.rejects(repository.transaction(async session => {
      await repository.insertAccount({
        username: 'Rollback', email: 'rollback@example.test', termsVersion: 'v1', privacyVersion: 'v1',
      }, session)
      throw new Error('injected rollback')
    }), /injected rollback/)
    assert.equal(await models.accounts.countDocuments({ usernameKey: 'rollback' }), 0)
    assert.equal(await models.reservations.countDocuments({ _id: 'rollback' }), 0)
    const account = await save('Permanent', 'permanent@example.test')
    assert.match(account.id, /^[0-9a-f-]{36}$/)
    await models.accounts.deleteOne({ _id: account.id })
    await assert.rejects(save('PERMANENT', 'different@example.test'), { code: 11000 })
  })

  await t.test('session and token expiry is enforced while TTL documents still exist', async () => {
    const expiresAt = new Date(+now + 60 * 60 * 1000)
    const session = await models.sessions.create({
      accountId: 'fixture', familyId: 'fixture-family', refreshHash: 'fixture-refresh-hash', createdAt: now, expiresAt,
    })
    const token = await models.tokens.create({
      accountId: 'fixture', tokenHash: 'fixture-token-hash', purpose: 'verification', createdAt: now, expiresAt,
    })
    assert.ok(await repository.findUnexpiredSession(session.id))
    assert.ok(await repository.findUnexpiredToken(token.tokenHash, token.purpose))
    assert.equal(await repository.findUnexpiredToken(token.tokenHash, 'reset'), null)
    now = expiresAt
    assert.equal(await repository.findUnexpiredSession(session.id), null)
    assert.equal(await repository.findUnexpiredToken(token.tokenHash, token.purpose), null)
    assert.ok(await models.sessions.exists({ _id: session.id }))
    assert.ok(await models.tokens.exists({ _id: token.id }))
  })

  const collections = await client.db(mongodbDatabase).listCollections({}, { nameOnly: true }).toArray()
  assert.deepEqual(collections.map(collection => collection.name).sort(), [
    'accounts', 'auth_events', 'auth_identities', 'auth_tokens', 'mail_outbox', 'mail_suppression', 'oidc_flows', 'rate_limits', 'recovery_requests', 'refresh_receipts', 'sessions', 'username_reservations',
  ])
})
