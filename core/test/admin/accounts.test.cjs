const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { maskedAddress } = require('../../dist/admin/accounts')
const { adminCore } = require('./fixture.cjs')

const day = 86_400_000, start = Date.parse('2026-12-01T00:00:00Z')
const id = number => '00000000-0000-4000-8000-' + String(number).padStart(12, '0')

/** Account `number` was created `number` hours after the start. Two of them share each creation time. */
function account(number, values = {}) {
  const createdAt = new Date(start + Math.floor(number / 2) * 3_600_000), username = 'Pilot_' + String(number).padStart(5, '0')
  return { _id: id(number), username, usernameKey: username.toLowerCase(), emailKey: `pilot${number}@example.test`, createdAt, verificationDeadline: new Date(+createdAt + 7 * day),
    emailVerifiedAt: createdAt, passwordHash: 'secret-password-hash', deletionProofHash: 'secret-proof', termsVersion: '1', privacyVersion: '1', status: 'active', ...values }
}
const session = (number, accountId, values = {}) => ({ _id: id(9_000_000 + number), accountId, familyId: 'secret-family', refreshHash: 'secret-refresh-' + number,
  createdAt: new Date(start + number * 1000), expiresAt: new Date('2100-01-01'), identityId: 'secret-identity', ...values })

async function pages(get, path) {
  const items = []
  for (let cursor = '', count = 0; count < 50; count++) {
    const { status, body } = await get(path + (cursor && `${path.includes('?') ? '&' : '?'}cursor=${cursor}`))
    assert.equal(status, 200, path)
    items.push(...body.items)
    if (!body.nextCursor) return items
    cursor = body.nextCursor
  }
  assert.fail('The list does not end')
}

test('accounts can be found, sorted and paged, show no secret, and change nothing', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core
  const { page: viewer } = await core.member('ada', 'viewer')
  await db.collection('accounts').insertMany([
    ...Array.from({ length: 57 }, (_, number) => account(number)),
    account(57, { emailVerifiedAt: undefined }), account(58, { status: 'suspended' }), account(59, { status: 'deleted', deletionDeadline: new Date('2027-01-20') }),
    account(60, { username: 'Other', usernameKey: 'other', emailKey: 'é@example.test' }),
  ])
  await db.collection('auth_identities').insertMany([{ _id: randomUUID(), accountId: id(3), issuer: 'https://accounts.google.com', subject: 'secret-subject', createdAt: new Date() },
    { _id: randomUUID(), accountId: id(4), issuer: 'https://idp.example.test', subject: 'secret-subject', createdAt: new Date() }])
  await db.collection('sessions').insertMany([...Array.from({ length: 30 }, (_, number) => session(number, id(3))), session(40, id(3), { revokedAt: new Date(start) }), session(41, id(4))])
  await db.collection('characters').insertMany([{ _id: 'run-dead', version: 1, accountId: id(3), status: 'dead', ownedShipId: 'ship-1', carried: { inventory: 'secret-inventory' } },
    { _id: 'run-lost', version: 1, accountId: id(3), status: 'dead', ownedShipId: 'ship-2' }, { _id: 'run-now', version: 1, accountId: id(3), status: 'alive', ownedShipId: 'ship-3' }])
  await db.collection('character_terminal_outcomes').insertOne({ _id: 'run-dead', version: 1, cause: 'hazard' })
  const watched = ['accounts', 'auth_identities', 'sessions', 'characters', 'character_terminal_outcomes', 'auth_events']
  const snapshot = async () => JSON.stringify(await Promise.all(watched.map(name => db.collection(name).find().sort({ _id: 1 }).toArray())))
  const before = await snapshot()

  const newest = await pages(viewer.get, 'accounts?limit=7')
  assert.equal(newest.length, 61)
  assert.equal(new Set(newest.map(one => one.id)).size, 61)
  assert.deepEqual(newest.map(one => one.id), Array.from({ length: 61 }, (_, number) => id(60 - number)))
  assert.deepEqual((await pages(viewer.get, 'accounts?limit=100&sort=createdAt')).map(one => one.id), newest.map(one => one.id).reverse())
  assert.equal((await viewer.get('accounts')).body.items.length, 25)
  const ids = async path => (await pages(viewer.get, path)).map(one => one.id)
  assert.deepEqual(await ids('accounts?status=unverified'), [id(57)])
  assert.deepEqual(await ids('accounts?status=suspended'), [id(58)])
  assert.deepEqual(await ids('accounts?status=deleted'), [id(59)])
  assert.equal((await ids('accounts?status=active&limit=10')).length, 59)
  assert.deepEqual(await ids('accounts?search=PILOT_0001&limit=3'), Array.from({ length: 10 }, (_, number) => id(10 + number)))
  assert.deepEqual(await ids('accounts?search=pilot_0005&status=suspended'), [id(58)])
  assert.deepEqual(await ids('accounts?search=nobody'), [])

  // The exact shape. A new field gets out only when somebody adds it here, too.
  assert.deepEqual((await viewer.get('accounts/' + id(3))).body, { id: id(3), username: 'Pilot_00003', status: 'active', createdAt: '2026-12-01T01:00:00.000Z', address: 'p***@example.test',
    emailVerifiedAt: '2026-12-01T01:00:00.000Z', verificationDeadline: null, deletionDeadline: null, providers: ['google'] })
  assert.deepEqual((await viewer.get('accounts/' + id(4))).body.providers, ['other'])
  const unverified = (await viewer.get('accounts/' + id(57))).body
  assert.deepEqual([unverified.emailVerifiedAt, unverified.verificationDeadline], [null, '2026-12-09T04:00:00.000Z'])
  assert.equal((await viewer.get('accounts/' + id(59))).body.deletionDeadline, '2027-01-20T00:00:00.000Z')
  assert.equal(maskedAddress('é@example.test'), 'é***@example.test')
  assert.equal(maskedAddress('"a@b"@example.test'), '"***@example.test')

  assert.deepEqual((await viewer.get(`accounts/${id(3)}/characters`)).body, { items: [{ id: 'run-now', status: 'alive', shipId: 'ship-3', deathCause: null },
    { id: 'run-dead', status: 'dead', shipId: 'ship-1', deathCause: 'hazard' }, { id: 'run-lost', status: 'dead', shipId: 'ship-2', deathCause: null }], nextCursor: null })
  const sessions = await pages(viewer.get, `accounts/${id(3)}/sessions?limit=4`)
  assert.equal(sessions.length, 31)
  assert.deepEqual(sessions[0], { id: id(9_000_040), createdAt: '2026-12-01T00:00:40.000Z', lastRefreshedAt: null, expiresAt: '2100-01-01T00:00:00.000Z', revokedAt: '2026-12-01T00:00:00.000Z' })
  assert.deepEqual((await viewer.get(`accounts/${id(5)}/sessions`)).body, { items: [], nextCursor: null })
  for (const path of ['', '/characters', '/sessions']) for (const wrong of [id(999), '%24ne', 'x'.repeat(200)]) assert.equal((await viewer.get('accounts/' + wrong + path)).status, 404)

  const everything = JSON.stringify([newest, sessions, await pages(viewer.get, `accounts/${id(3)}/characters`)])
  assert.doesNotMatch(everything, /secret|pilot3@/)
  assert.equal(await snapshot(), before)
})

test('a list refuses what it does not offer, and a cursor of another question', { timeout: 30_000 }, async t => {
  const core = await adminCore(t)
  const { page } = await core.member('ada', 'viewer')
  await core.db.collection('accounts').insertMany(Array.from({ length: 5 }, (_, number) => account(number)))
  const { nextCursor } = (await page.get('accounts?limit=2')).body
  assert.equal((await page.get('accounts?limit=3&cursor=' + nextCursor)).status, 200)
  const edited = parts => Buffer.from(JSON.stringify(parts)).toString('base64url')
  const [question] = JSON.parse(Buffer.from(nextCursor, 'base64url'))
  for (const query of ['limit=0', 'limit=101', 'limit=1e1', 'limit=', 'sort=emailKey', 'sort=username', 'sort=__proto__', 'status=gone', 'status[$ne]=active', 'status=active&status=deleted', 'search=ab', 'search=.*x',
    'search=pilot&sort=createdAt', 'email=a', 'address=pilot3@example.test', 'cursor=x', 'sort=createdAt&cursor=' + nextCursor, 'status=active&cursor=' + nextCursor,
    'cursor=' + edited([question, 'd', { $gt: 0 }, 'x']), 'cursor=' + edited([question, 'v', 1, { $gt: '' }]), 'cursor=' + edited([question, 'd', 1e300, 'x'])]) {
    assert.equal((await page.get('accounts?' + query)).status, 400, query)
  }
  assert.equal((await page.get(`accounts/${id(1)}/characters?cursor=${nextCursor}`)).status, 400)
})

test('only operators see an address, and every sensitive read is recorded before its answer', { timeout: 30_000 }, async t => {
  const core = await adminCore(t), { db } = core
  await db.collection('accounts').insertOne(account(1))
  const { page: viewer } = await core.member('vic', 'viewer'), { page: operator } = await core.member('ola', 'operator')
  const events = async () => {
    const found = await db.collection('admin_audit').find({ action: /^(accounts|sessions)\./ }).sort({ at: 1, _id: 1 }).toArray()
    await db.collection('admin_audit').deleteMany({})
    return found.map(({ action, outcome, targetId = null, targetKind = null }) => [action, outcome, targetKind, targetId])
  }
  const find = (page, address) => page.post('accounts/find-by-address', { address })
  assert.equal((await viewer.get(`accounts/${id(1)}/address`)).status, 403)
  assert.equal((await find(viewer, 'pilot1@example.test')).status, 403)
  assert.deepEqual(await events(), [['accounts.read-address', 'denied', null, null], ['accounts.read-address', 'denied', null, null]])
  assert.deepEqual((await operator.get(`accounts/${id(1)}/address`)).body, { address: 'pilot1@example.test' })
  assert.deepEqual((await find(operator, ' Pilot1@Example.test ')).body, { id: id(1) })
  assert.deepEqual((await find(operator, 'pilot@example.test')).body, { id: null })
  await viewer.get('accounts/' + id(1))
  await viewer.get(`accounts/${id(1)}/sessions`)
  await viewer.get('accounts/' + id(2))
  assert.equal((await viewer.get('accounts')).status, 200)
  assert.deepEqual(await events(), [['accounts.read-address', 'succeeded', 'account', id(1)], ['accounts.find-by-address', 'succeeded', 'account', id(1)], ['accounts.find-by-address', 'failed', null, null],
    ['accounts.read', 'succeeded', 'account', id(1)], ['sessions.read', 'succeeded', 'account', id(1)], ['accounts.read', 'failed', 'account', id(2)]])
  for (const body of [undefined, {}, { address: 'pilot1' }, { address: { $ne: null } }, { address: 'a@b.c', id: 1 }]) assert.equal((await operator.post('accounts/find-by-address', body)).status, 400)
  assert.equal((await operator.post('accounts/find-by-address', { address: 'pilot1@example.test' }, { 'x-csrf-token': '' })).status, 403)

  t.mock.method(core.repository.models.audit, 'create', async () => { throw Error('lost') })
  for (const path of ['', '/address', '/sessions']) {
    const { status, body } = await operator.get('accounts/' + id(1) + path)
    assert.equal(status, 503)
    assert.doesNotMatch(JSON.stringify(body), /pilot/i)
  }
})

test('each list reads little more than its page from an index', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core
  const { page } = await core.member('ada', 'viewer')
  await db.collection('accounts').insertMany(Array.from({ length: 4000 }, (_, number) =>
    account(number, { ...(number % 10 === 0 && { status: 'suspended' }), ...(number % 10 === 1 && { emailVerifiedAt: undefined }) })))
  await db.collection('sessions').insertMany(Array.from({ length: 2000 }, (_, number) => session(number, id(number % 2))))
  await db.collection('characters').insertMany(Array.from({ length: 2000 }, (_, number) => ({ _id: 'run-' + number, version: 1, accountId: id(number % 2), status: number < 2 ? 'alive' : 'dead', ownedShipId: 's' })))
  await db.command({ profile: 2 })
  for (const path of ['accounts?', 'accounts?sort=createdAt', 'accounts?status=suspended', 'accounts?status=suspended&sort=createdAt', 'accounts?status=unverified', 'accounts?search=pilot_0', `accounts/${id(1)}/sessions?`, `accounts/${id(1)}/characters?`]) {
    const { nextCursor } = (await page.get(path)).body
    await db.collection('system.profile').findOne()
    const since = new Date()
    assert.equal((await page.get(`${path}&cursor=${nextCursor}`)).body.items.length, 25, path)
    const reads = await db.collection('system.profile').find({ ts: { $gte: since }, op: 'query', ns: { $nin: [db.databaseName + '.system.profile'] } }).toArray()
    assert.ok(reads.length >= 2)
    // At most twice a page: one part for equal values, one for the values after them.
    for (const { ns, docsExamined, keysExamined, hasSortStage, planSummary } of reads) {
      if (ns.endsWith('.admin_staff')) continue
      assert.ok(docsExamined <= 2 * 26 && keysExamined <= 80 && !hasSortStage && !/COLLSCAN/.test(planSummary), `${path}: ${ns} ${planSummary} ${keysExamined} keys, ${docsExamined} documents`)
    }
  }
  await db.command({ profile: 0 })
})
