const assert = require('node:assert/strict')
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { setTimeout: delay } = require('node:timers/promises')
const { test } = require('node:test')
const { MongoClient } = require('mongodb')
const WebSocket = require('ws')
const { accountLifecycle } = require('../dist/account-lifecycle/service')
const { lockGameplaySession } = require('../dist/accounts/gameplay-session')
const { endExpiredAccounts } = require('../dist/accounts/provisional')
const { openAccountRepository } = require('../dist/accounts/repository')
const { hashNewPassword } = require('../dist/auth/password')
const { accountEmailChanges } = require('../dist/email-change/service')
const { attachGameplayGateway } = require('../dist/gameplay-network/gateway')
const { gameplayPath, gameplaySubprotocol } = require('../dist/gameplay-network/protocol')
const { localOidc } = require('../dist/oidc/service')
const { accountPasswords } = require('../dist/passwords/service')
const { databaseAccess } = require('../dist/sessions/access-feed')
const { liveAccess } = require('../dist/sessions/live-access')
const { accountSessions, suspendAccount } = require('../dist/sessions/service')
const { localAuthMongoUri } = require('./local-auth-mongo.cjs')

const api = 'https://core.example.test', password = 'synthetic password fixture'
const screenPassword = async () => 'A'.repeat(35) + ':0'
const day = 86_400_000

async function fixture(t) {
  const mongodbUri = localAuthMongoUri(), mongodbDatabase = 'salimon_access_test_' + randomUUID().replaceAll('-', '')
  let ahead = 0
  const clock = { now: () => new Date(Date.now() + ahead) }
  const repository = await openAccountRepository({ mongodbUri, mongodbDatabase }, clock)
  const client = new MongoClient(mongodbUri, { monitorCommands: true })
  const lives = []
  t.after(async () => {
    await Promise.all(lives.map(live => live.close()))
    await repository.close()
    await client.db(mongodbDatabase).dropDatabase()
    await client.close()
  })
  await repository.applyIndexes()
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  const mails = [], outbox = { enqueue: async mail => { mails.push(mail) } }
  const abuseKey = randomBytes(32), validateCaptcha = async () => true
  const auth = await accountSessions({ repository, clock, abuseKey, csrfKey: randomBytes(32), validateCaptcha, securityOutbox: outbox,
    keyring: { issuer: api, audience: 'fixture', activeKeyId: 'current', privateKey, publicKeys: new Map([['current', publicKey]]) } })
  const passwordHash = await hashNewPassword(password, screenPassword)
  let made = 0
  const db = client.db(mongodbDatabase)
  return {
    repository, clock, auth, mails, outbox, abuseKey, validateCaptcha, db, client,
    pass: ms => { ahead += ms },
    /** With `silent` the database reports nothing, so only this process itself can notice a change. */
    live({ silent = false, revalidateMs = 60_000, listen = repository.onAccessChange } = {}) {
      const source = databaseAccess(db, clock, 200)
      const live = liveAccess({ clock, listen, revalidateMs, timeoutMs: 5000,
        source: silent ? { ...source, watch: events => source.watch({ ...events, changed() {} }) } : source })
      lives.push(live)
      return live
    },
    async player({ verified = true } = {}) {
      const name = 'Scout' + ++made
      const account = await repository.transaction(async session => {
        const row = await repository.insertAccount({ username: name, email: name + '@example.test', termsVersion: 'terms', privacyVersion: 'privacy' }, session)
        await repository.models.accounts.updateOne({ _id: row.id }, { $set: { passwordHash, ...(verified && { emailVerifiedAt: clock.now() }) } }, { session })
        return row
      })
      const identity = await repository.models.identities.create({ accountId: account.id, issuer: 'https://issuer.example.test', subject: name, createdAt: clock.now() })
      const signIn = async () => {
        const issued = await auth.issueFederated(account.id, identity.id)
        return { ...issued, claims: auth.claims(issued.access) }
      }
      return { id: account.id, email: name.toLowerCase() + '@example.test', signIn }
    },
  }
}

test('every change by this process stops the access before its caller continues', { timeout: 60_000 }, async t => {
  const f = await fixture(t), { repository, auth, clock, mails, outbox, abuseKey } = f
  const live = f.live({ silent: true })
  const passwords = accountPasswords(repository, abuseKey, api, { outbox, screenPassword }, clock)
  const emails = accountEmailChanges(repository, abuseKey, api, { outbox }, clock)
  const lifecycle = accountLifecycle(repository, abuseKey, api, { outbox, screenPassword }, clock)
  t.after(() => lifecycle.beforeApplicationShutdown())
  const oidc = localOidc({ repository, clock, outbox, provider: { issuer: 'https://issuer.example.test', clientId: 'fixture',
    authorizationEndpoint: 'https://issuer.example.test/authorize' }, callbackUrl: api + '/api/v1/auth/google/callback', flowKey: randomBytes(32),
  termsVersion: 'terms', privacyVersion: 'privacy' }, auth, api, abuseKey, f.validateCaptcha)
  const secretOf = kind => new URLSearchParams(new URL(mails.findLast(mail => mail.kind === kind).url).hash.slice(1)).get('token')

  /** Two sessions of one player. `change` runs from the first one. */
  const check = async (name, change, { own = 'denied', other = 'denied', verified } = {}) => {
    const player = await f.player({ verified }), first = await player.signIn(), second = await player.signIn()
    const grants = [await live.open(first.claims), await live.open(second.claims)]
    assert.deepEqual(grants.map(grant => grant.access()), ['allowed', 'allowed'], name)
    // Nothing is served from the moment the change can be seen, whatever the caller does next.
    let served = false
    const watch = setInterval(async () => {
      const allowed = grants.map(grant => grant.access() === 'allowed')
      const facts = await databaseAccess(f.db, clock).read([first.claims, second.claims], 1000)
      if (grants.some((grant, index) => allowed[index] && !facts[index].allowed && grant.access() === 'allowed')) served = true
    }, 5)
    try {
      assert.ok(await change(player, first, second), name)
      for (const [index, expected] of [own, other].entries()) if (expected === 'denied') assert.notEqual(grants[index].access(), 'allowed', name)
      await Promise.all(grants.map(grant => grant.settled()))
    } finally { clearInterval(watch) }
    assert.deepEqual(grants.map(grant => grant.access()), [own, other], name)
    assert.equal(served, false, name)
    for (const grant of grants) grant.release()
  }

  await check('logout', async ({ id }, { claims }) => { await auth.revoke(id, claims.sessionId); return true }, { other: 'allowed' })
  await check('logout everywhere', async ({ id }) => { await auth.revokeAll(id); return true })
  await check('suspension', ({ id }) => suspendAccount(repository, id, clock))
  await check('password change', ({ id }, { claims }) => passwords.update(claims, 'another synthetic password', password, '192.0.2.1'), { own: 'allowed' })
  await check('password reset', async ({ email }) => {
    await passwords.enqueueReset(await passwords.admitReset(email, '192.0.2.1'), '192.0.2.1')
    await passwords.waitForResetRequests()
    return passwords.reset(secretOf('reset'), 'another synthetic password', '192.0.2.1')
  })
  await check('new address', async (_, { claims, access }) => {
    await emails.request(await auth.context(access), 'new-address@example.test', '192.0.2.1')
    return emails.confirm(claims, secretOf('email-change'), '192.0.2.1')
  }, { own: 'allowed' })
  await check('provider unlinked', (_, { claims }) => oidc.unlink(claims))
  await check('deletion', (_, { claims }) => lifecycle.remove(claims, '192.0.2.1'))
  await check('replayed refresh token', async (_, first) => {
    assert.equal((await auth.refresh(first.refresh, randomUUID(), first.csrf, '192.0.2.1')).kind, 'rotated')
    f.pass(6000)
    return (await auth.refresh(first.refresh, randomUUID(), first.csrf, '192.0.2.1')).kind === 'denied'
  }, { other: 'allowed' })

  // A transaction that fails takes nothing away for good.
  const player = await f.player(), { claims } = await player.signIn(), grant = await live.open(claims)
  await assert.rejects(repository.transaction(async session => {
    const { changesAccess } = require('../dist/accounts/access-changes')
    changesAccess(player.id, session)
    assert.equal(grant.access(), 'uncertain')
    throw Error('synthetic failure')
  }))
  await grant.settled()
  assert.equal(grant.access(), 'allowed')
  grant.release()

  // The end of the seven days needs no reading, and the sweep removes the account afterwards.
  const unverified = await f.player({ verified: false }), session = await unverified.signIn()
  f.pass(6 * day + 20 * 3_600_000)
  const late = await unverified.signIn(), waiting = await live.open(late.claims)
  assert.equal(await live.open(session.claims), null)
  assert.equal(waiting.access(), 'allowed')
  f.pass(4 * 3_600_000)
  assert.notEqual(waiting.access(), 'allowed')
  assert.equal(await endExpiredAccounts(repository, clock), 1)
  await waiting.settled()
  assert.equal(waiting.access(), 'denied')
})

test('changes from outside arrive through the feed, and gameplay writes are not among them', { timeout: 40_000 }, async t => {
  const f = await fixture(t), { repository, db, clock } = f
  const live = f.live({ listen: () => () => undefined })
  const finds = []
  f.client.on('commandStarted', ({ commandName, command }) => { if (commandName === 'find') finds.push(command.find) })
  const players = await Promise.all(Array.from({ length: 4 }, () => f.player()))
  const sessions = await Promise.all(players.map(player => player.signIn()))
  const grants = await Promise.all(sessions.map(({ claims }) => live.open(claims)))
  await delay(300)
  finds.length = 0
  // Every durable gameplay write locks the session. It must not cause a reading each time.
  for (let write = 0; write < 10; write++) {
    await repository.transaction(session => lockGameplaySession(db, session, players[3].id, sessions[3].claims.sessionId, clock.now()).catch(() => undefined))
    await repository.models.accounts.updateOne({ _id: players[3].id }, { $inc: { sessionRevision: 1 } })
    await repository.models.sessions.updateOne({ _id: sessions[3].claims.sessionId }, { $inc: { gameplayRevision: 1 } }, { strict: false })
  }
  await delay(500)
  assert.deepEqual(finds, [])

  const gone = async (index, change) => {
    const told = Promise.withResolvers(), began = performance.now()
    grants[index].onDenied(told.resolve)
    await change()
    await told.promise
    return performance.now() - began
  }
  const delays = [
    await gone(0, () => db.collection('sessions').updateOne({ _id: sessions[0].claims.sessionId }, { $set: { revokedAt: clock.now() } })),
    await gone(1, () => db.collection('accounts').updateOne({ _id: players[1].id }, { $set: { status: 'suspended' } })),
    await gone(2, () => db.collection('sessions').deleteOne({ _id: sessions[2].claims.sessionId })),
  ]
  t.diagnostic('external changes took ' + delays.map(Math.round).join(', ') + ' ms')
  assert.ok(delays.every(ms => ms < 3000))
  assert.equal(grants[3].access(), 'allowed')

  // The server drops the cursors. The driver goes on from the last position, so a change in between still arrives.
  const { cursor } = await f.client.db('admin').aggregate([{ $currentOp: { idleCursors: true, allUsers: true } },
    { $match: { ns: db.databaseName + '.sessions', 'cursor.tailable': true } }]).next()
  await db.command({ killCursors: 'sessions', cursors: [cursor.cursorId] })
  assert.ok(await gone(3, () => db.collection('sessions').updateOne({ _id: sessions[3].claims.sessionId }, { $set: { revokedAt: clock.now() } })) < 5000)

  // A feed that cannot go on ends the trust until it is open again.
  const player = await f.player(), grant = await live.open((await player.signIn()).claims)
  await db.collection('accounts').rename('accounts_away')
  for (let attempt = 0; grant.access() === 'allowed' && attempt < 300; attempt++) await delay(10)
  assert.notEqual(grant.access(), 'allowed')
  await db.collection('accounts_away').rename('accounts')
  if (grant.access() !== 'denied') await grant.settled()
})

test('the feed is ready at once, and nothing falls between its two streams', { timeout: 40_000 }, async t => {
  const { db, clock, repository } = await fixture(t)
  for (let round = 0; round < 5; round++) {
    const opened = Promise.withResolvers(), seen = new Set(), ids = []
    const began = performance.now()
    const feed = databaseAccess(db, clock).watch({ changed: id => seen.add(id), opened: () => opened.resolve(performance.now() - began), lost: opened.reject })
    try {
      const ms = await opened.promise
      assert.ok(ms < 800, String(ms))
      // Changes from the very moment on which the feed says that it reports everything.
      for (let index = 0; index < 20; index++) {
        const _id = randomUUID()
        ids.push(_id)
        await db.collection('sessions').insertOne({ _id, accountId: 'a', refreshHash: _id, familyId: _id, expiresAt: new Date(Date.now() + 60_000) })
        await db.collection('sessions').deleteOne({ _id })
      }
      for (let attempt = 0; !ids.every(id => seen.has(id)) && attempt < 300; attempt++) await delay(10)
      assert.ok(ids.every(id => seen.has(id)))
    } finally { await feed.close() }
  }
  assert.equal(await repository.models.sessions.countDocuments(), 0)
})

test('32 players at 30 snapshots a second read the database only in batches', { timeout: 60_000 }, async t => {
  const f = await fixture(t)
  const live = f.live({ revalidateMs: 1000 })
  const reads = { find: 0, documents: 0, other: 0 }
  f.client.on('commandSucceeded', ({ commandName, reply }) => {
    if (commandName === 'find') { reads.find++; reads.documents += reply.cursor.firstBatch.length } else if (commandName !== 'getMore') reads.other++
  })
  const sessions = await Promise.all(Array.from({ length: 32 }, async () => (await f.player()).signIn()))
  const server = createServer()
  const listeners = new Set()
  let tick = 0
  const gateway = attachGameplayGateway(server, {
    origins: ['https://client.example.test'],
    limits: { connections: 32, handshakeMs: 5000, revalidateMs: 1000, ownerRequestMs: 5000, inboundBytes: 1024, queuedCommands: 4,
      commandsPerSecond: 100, outboundBytes: 262_144, pendingHandshakes: 32, handshakesPerClient: 32, attemptsPerClientPerMinute: 100 },
    authenticate: async token => live.open(f.auth.claims(token)),
    authority: { ready: () => true, admit: async () => 'accepted',
      observe: async () => ({ snapshot: { tick: String(tick), epochS: 0, catalogRevision: 'world', entities: [] }, interest: new Set(), scanner: new Set() }),
      onPublished(listener) { listeners.add(listener); return () => listeners.delete(listener) } },
  })
  t.after(() => new Promise(resolve => { gateway.close(); server.close(resolve) }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let received = 0
  const sockets = await Promise.all(sessions.map(async ({ access }) => {
    const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + gameplayPath, gameplaySubprotocol,
      { headers: { Origin: 'https://client.example.test', Cookie: '__Host-salimon-access=' + access } })
    ws.on('message', () => { received++ })
    await once(ws, 'open')
    return ws
  }))
  await delay(200)
  Object.assign(reads, { find: 0, documents: 0, other: 0 })
  received = 0
  const seconds = 5, began = performance.now()
  const publisher = setInterval(() => { tick++; for (const listener of listeners) listener() }, 1000 / 30)
  await delay(seconds * 1000)
  clearInterval(publisher)
  const elapsed = (performance.now() - began) / 1000
  t.diagnostic(JSON.stringify({ elapsed, received, ...reads }))
  assert.ok(received > 32 * 20 * seconds, String(received))
  // Two queries and 64 documents for each interval, whatever the snapshot rate is.
  assert.ok(reads.find >= 2 * (seconds - 2) && reads.find <= 2 * (seconds + 1), String(reads.find))
  assert.equal(reads.documents, reads.find * 32)
  assert.equal(reads.other, 0)
  // All of them lose their access at once.
  const closed = sockets.map(ws => once(ws, 'close'))
  await f.db.collection('sessions').updateMany({}, { $set: { revokedAt: new Date() } })
  assert.deepEqual((await Promise.all(closed)).map(([code]) => code), Array(32).fill(1008))
})
