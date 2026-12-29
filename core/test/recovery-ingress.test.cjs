const assert = require('node:assert/strict')
const { randomBytes, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('./local-auth-mongo.cjs')
const { accountLifecycle } = require('../dist/account-lifecycle/service')
const { openAccountRepository } = require('../dist/accounts/repository')
const { recoveryIngress } = require('../dist/accounts/recovery-ingress')
const { hashToken } = require('../dist/auth/tokens')
const { accountPasswords } = require('../dist/passwords/service')

async function fixture(t, { indexes = true } = {}) {
  const uri = localAuthMongoUri()
  const database = 'recovery_test_' + randomUUID().replaceAll('-', '')
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 })
  let repository
  t.after(async () => {
    await repository?.close()
    try { await client.db(database).dropDatabase() } finally { await client.close() }
  })
  await requireLocalReplicaPrimary(client)
  let now = Date.now()
  const clock = { now: () => new Date(now) }
  repository = await openAccountRepository({ mongodbUri: uri, mongodbDatabase: database }, clock)
  if (indexes) {
    await repository.applyIndexes()
    await repository.verifyRuntimeSchema()
  }
  const key = randomBytes(32), digestKey = randomBytes(32)
  return { repository, clock, key, digestKey, db: client.db(database), requests: repository.models.recoveryRequests,
    advance: ms => { now += ms }, queue: (kind = 'reset') => recoveryIngress(repository, key, digestKey, kind, clock) }
}
const anyone = async () => true
const client = index => `192.0.${index >> 8}.${index & 255}`

test('concurrent admissions stay within every limit, and failed work is kept', { timeout: 60_000 }, async t => {
  const { queue, requests, advance } = await fixture(t)
  const first = queue(), second = queue()
  for (let batch = 0; batch < 10; batch++) {
    await Promise.all([0, 1, 2, 3].map(offset => (offset % 2 ? first : second)
      .submit(`fixture-${batch * 4 + offset}@example.test`, client(batch * 4 + offset), anyone)))
  }
  assert.equal(await requests.countDocuments(), 32)
  assert.equal(await first.submit('overflow@example.test', client(99), anyone), false)
  // The other kind has room of its own.
  assert.equal(await queue('reactivation').submit({ emailKey: 'fixture-0@example.test' }, client(0), anyone), true)

  await assert.rejects(first.processNext(async () => { throw Error('fixture rollback') }), /fixture rollback/)
  assert.equal(await requests.countDocuments({ kind: 'reset' }), 32)
  const processed = new Set()
  const drain = () => Promise.all([first, second].map(async worker => {
    for (;;) {
      let committed
      if (!await worker.processNext(async value => { committed = value })) break
      assert.equal(processed.has(committed), false)
      processed.add(committed)
    }
  }))
  await drain()
  // The failed one let the others pass and is due a little later.
  assert.equal(processed.size, 31)
  advance(5000)
  await drain()
  assert.equal(processed.size, 32)

  assert.equal(await first.submit('old@example.test', client(1), anyone), true)
  advance(30 * 60_000)
  assert.equal(await second.processNext(async () => assert.fail('Expired request executed')), false)
  assert.equal(await second.submit('new@example.test', client(1), anyone), true)
  assert.equal(await first.processNext(async value => assert.equal(value, 'new@example.test')), true)
})

test('one identifier and one client cannot fill the queue, and a request that stays out costs nothing', { timeout: 60_000 }, async t => {
  const { queue, requests } = await fixture(t)
  const workers = [queue(), queue()]
  let spent = 0
  const counted = async () => { spent++; return true }
  const same = await Promise.all(Array.from({ length: 12 }, (_, index) => workers[index % 2].submit('victim@example.test', client(index), anyone)))
  assert.equal(same.filter(Boolean).length, 1)
  const greedy = await Promise.all(Array.from({ length: 12 }, (_, index) => workers[index % 2].submit(`greedy-${index}@example.test`, '198.51.100.7', anyone)))
  assert.equal(greedy.filter(Boolean).length, 2)
  // Addresses of one IPv6 network are one client.
  assert.deepEqual([await workers[0].submit('v6-1@example.test', '2001:db8::1', anyone), await workers[0].submit('v6-2@example.test', '2001:db8::2', anyone),
    await workers[0].submit('v6-3@example.test', '2001:db8::3', anyone)], [true, true, false])
  assert.equal(await workers[0].submit('victim@example.test', client(50), counted), false)
  assert.equal(await workers[0].submit('another@example.test', '198.51.100.7', counted), false)
  assert.equal(spent, 0)
  assert.equal(await workers[0].submit('refused@example.test', client(51), async () => false), false)
  assert.equal(await requests.countDocuments(), 5)
  // Nobody else has to wait for the greedy client.
  assert.equal(await workers[0].submit('honest@example.test', client(52), anyone), true)

  const stored = JSON.stringify(await requests.find().lean())
  for (const secret of ['victim', 'example.test', '198.51.100.7', '2001:db8']) assert.ok(!stored.includes(secret), secret)
  // A finished request makes room for the next one with the same identifier.
  while (await workers[1].processNext(async () => undefined)) { /* drained */ }
  assert.equal(await workers[0].submit('victim@example.test', '198.51.100.7', anyone), true)
})

test('work that always fails ends after five attempts and never blocks the others', async t => {
  const { queue, requests, advance } = await fixture(t)
  const worker = queue()
  await worker.submit('broken@example.test', client(1), anyone)
  advance(1)
  await worker.submit('fine@example.test', client(2), anyone)
  const seen = []
  const process = async value => { seen.push(value); if (value.startsWith('broken')) throw Error('fixture failure') }
  await assert.rejects(worker.processNext(process))
  assert.equal(await queue().processNext(process), true)
  assert.equal(await worker.processNext(process), false)
  for (let attempt = 1; attempt < 5; attempt++) {
    assert.equal(await requests.countDocuments(), 1)
    advance(5000 * 3 ** (attempt - 1))
    await assert.rejects(queue().processNext(process))
  }
  assert.equal(await requests.countDocuments(), 0)
  assert.deepEqual(seen, ['broken@example.test', 'fine@example.test', ...Array(4).fill('broken@example.test')])
})

test('up to three reset links stay valid beside each other until one is used', { timeout: 60_000 }, async t => {
  const { repository, clock, key, digestKey, advance } = await fixture(t)
  const mails = [], outbox = { enqueue: async mail => { mails.push(mail) } }
  const service = () => accountPasswords(repository, digestKey, 'https://core.example.test', { outbox, screenPassword: async () => 'A'.repeat(35) + ':0', ingressKey: key }, clock)
  const passwords = service(), worker = service()
  const email = 'player@example.test', { tokens, accounts, sessions } = repository.models
  const account = await repository.transaction(session => repository.insertAccount({ username: 'LinkScout', email, termsVersion: 't', privacyVersion: 'p' }, session))
  await accounts.updateOne({ _id: account.id }, { $set: { emailVerifiedAt: clock.now(), passwordHash: 'fixture' } })
  const live = () => tokens.countDocuments({ purpose: 'reset', consumedAt: null, expiresAt: { $gt: clock.now() } })
  let from = 0
  const ask = async (address = email) => {
    await passwords.enqueueReset(await passwords.admitReset(address, client(++from)), client(from))
    while (await worker.processNextReset()) { /* drained */ }
  }
  const tokenOf = mail => new URLSearchParams(new URL(mail.url).hash.slice(1)).get('token')

  // The token of an earlier version occupies one of the places and stays usable.
  const legacy = 'L'.repeat(43)
  await tokens.create({ slot: hashToken(JSON.stringify(['reset', account.id, null])), purpose: 'reset', accountId: account.id, addressKey: email,
    tokenHash: hashToken(legacy), createdAt: clock.now(), expiresAt: new Date(+clock.now() + 30 * 60_000), consumedAt: null })
  advance(1000)
  await ask()
  await ask()
  assert.equal(await live(), 3)
  assert.ok(await tokens.exists({ tokenHash: hashToken(legacy) }))
  await ask()
  // The fourth would have to end one of the three, so nothing is sent.
  assert.equal(await live(), 3)
  assert.equal(mails.length, 2)
  await ask('nobody@example.test')
  assert.equal(mails.length, 2)

  // Three an hour, whatever the number of valid links is.
  advance(31 * 60_000)
  assert.equal(await live(), 0)
  await ask()
  await ask()
  assert.equal(mails.length, 2)
  advance(30 * 60_000)
  for (let count = 0; count < 4; count++) await ask()
  assert.equal(mails.length, 5)
  assert.equal(await live(), 3)

  await sessions.create({ accountId: account.id, familyId: 'f', refreshHash: 'r', createdAt: clock.now(), expiresAt: new Date(+clock.now() + 60_000) })
  const links = mails.slice(-3).map(tokenOf), used = await Promise.all(links.map(token => passwords.reset(token, 'another synthetic password', client(200))))
  assert.equal(used.filter(Boolean).length, 1)
  assert.equal(await live(), 0)
  assert.equal(await sessions.countDocuments({ revokedAt: null }), 0)
  for (const token of links) assert.equal(await passwords.reset(token, 'another synthetic password', client(200)), false)
})

test('the new indexes accept requests that an earlier version left', async t => {
  const { repository, key, queue, db, clock, requests } = await fixture(t, { indexes: false })
  const { protectedPayload } = require('../dist/mail/protected-payload')
  await db.collection('recovery_requests').insertMany([0, 1, 2].map(slot => ({ _id: 'reset:' + slot, kind: 'reset', slot, createdAt: clock.now(),
    expiresAt: new Date(+clock.now() + 60_000), payload: protectedPayload(key).seal('recovery-request:reset:reset:' + slot, `old-${slot}@example.test`) })))
  await repository.applyIndexes()
  await repository.applyIndexes()
  await repository.verifyRuntimeSchema()
  assert.equal(await queue().submit('new@example.test', client(1), anyone), true)
  const seen = []
  while (await queue().processNext(async value => { seen.push(value) })) { /* drained */ }
  assert.deepEqual(seen.sort(), ['new@example.test', 'old-0@example.test', 'old-1@example.test', 'old-2@example.test'])
  assert.equal(await requests.countDocuments(), 0)
})

test('a reactivation request keeps the same bounds', async t => {
  const { repository, clock, key, digestKey, requests } = await fixture(t)
  const lifecycle = accountLifecycle(repository, digestKey, 'https://core.example.test', { outbox: { enqueue: async () => {} }, screenPassword: async () => '', ingressKey: key }, clock)
  await Promise.all(Array.from({ length: 6 }, () => lifecycle.requestRecovery({ identifier: 'Someone@example.test', ip: client(1) })))
  assert.equal(await requests.countDocuments(), 1)
  for (const name of ['one', 'two', 'three']) await lifecycle.requestRecovery({ identifier: name + '@example.test', ip: client(1) })
  assert.equal(await requests.countDocuments(), 2)
  while (await lifecycle.processNextRecovery()) { /* nobody has such an account */ }
  assert.equal(await requests.countDocuments(), 0)
})
