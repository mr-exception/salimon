const assert = require('node:assert/strict')
const { test } = require('node:test')
const { dashboardReader } = require('../../dist/admin/dashboard')
const { permissionsOf } = require('../../dist/admin/permissions')
const { adminCore } = require('./fixture.cjs')

const day = 86_400_000, today = Math.floor(Date.now() / day) * day
const account = (number, createdAt, values = {}) => ({ _id: 'account-' + number, username: 'secret-' + number, usernameKey: 'secret-' + number, emailKey: `secret-${number}@example.test`, status: 'active', createdAt: new Date(createdAt),
  emailVerifiedAt: new Date(createdAt), ...values })

test('the figures are those of the records, by whole days in UTC', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core, { page } = await core.member('ada', 'viewer')
  const empty = (await page.get('dashboard')).body
  assert.deepEqual([empty.accounts.value.active, empty.registrations.value.total, empty.registrations.value.days.length, empty.ships.value.lost], [{ count: 0, more: false }, 0, 30, { count: 0, more: false }])
  // Nobody plays here because no world runs, which is not the same as nobody playing.
  assert.deepEqual([empty.connected, empty.health.simulation, empty.health.mailWorker], [{ state: 'unavailable' }, 'off', 'unknown'])

  core.pass(11_000)
  await db.collection('accounts').insertMany([
    account(1, today - 6 * day), account(2, today - 6 * day + day - 1), account(3, today - 5 * day), account(4, today, { emailVerifiedAt: undefined }),
    account(5, today - 6 * day - 1, { status: 'suspended' }), account(6, today - 89 * day, { status: 'deleted' }), account(7, today - 90 * day),
  ])
  await db.collection('characters').insertMany([{ _id: 'a', status: 'alive', accountId: '1' }, { _id: 'b', status: 'dead', accountId: '1' }, { _id: 'c', status: 'dead', accountId: '1' }])
  await db.collection('ship_custody').insertOne({ _id: 's', shipId: 's' })
  const week = (await page.get('dashboard?days=7')).body, { days, total } = week.registrations.value
  assert.deepEqual([total, days.map(({ count }) => count)], [4, [2, 1, 0, 0, 0, 0, 1]])
  assert.deepEqual([days[0].date, days[6].date], [today - 6 * day, today].map(time => new Date(time).toISOString().slice(0, 10)))
  assert.equal((await page.get('dashboard?days=90')).body.registrations.value.total, 6)
  const number = figure => Object.fromEntries(Object.entries(figure.value).map(([name, { count }]) => [name, count]))
  assert.deepEqual([number(week.accounts), number(week.characters), number(week.ships)], [{ active: 5, unverified: 1, suspended: 1, deleted: 1 }, { alive: 1, dead: 2 }, { active: 1, lost: 0 }])
  assert.equal(week.accounts.source, 'durable')
  assert.doesNotMatch(JSON.stringify(week), /secret/)
  for (const query of ['days=8', 'days=3650', 'days=', 'from=2020-01-01']) assert.equal((await page.get('dashboard?' + query)).status, 400, query)
  assert.equal((await core.browser().request('GET', '/admin/dashboard')).status, 401)
})

test('a member gets only the figures that the member may see, and one failed source takes no other with it', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core
  const health = async () => ({ observedAt: '', database: { status: 'healthy' }, simulation: { status: 'off' }, mail: { worker: { status: 'unknown' }, sqs: { status: 'unknown' } } })
  const failing = { collection: name => name === 'accounts' ? { countDocuments: async () => { throw Error('secret') }, aggregate: () => ({ toArray: async () => { throw Error('secret') } }) } : db.collection(name) }
  const read = dashboardReader(failing, () => null, health)
  const all = await read({}, permissionsOf('viewer'))
  assert.deepEqual([all.accounts, all.registrations, all.ships.state, all.mail.state], [{ state: 'unavailable' }, { state: 'unavailable' }, 'known', 'known'])
  const some = await read({}, ['dashboard.read', 'ships.read'])
  assert.deepEqual([some.ships.state, some.accounts, some.registrations, some.characters, some.connected, some.mail, some.health], ['known', null, null, null, null, null, null])
})

test('many looks cost one read, and each read stays in its index', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core, { page } = await core.member('ada', 'viewer')
  await db.collection('accounts').insertMany(Array.from({ length: 3000 }, (_, number) => account(number, today - number * day / 10)))
  await db.command({ profile: 2 })
  const since = new Date(), answers = await Promise.all(Array.from({ length: 8 }, () => page.get('dashboard?days=7')))
  await db.command({ profile: 0 })
  assert.equal(new Set(answers.map(({ body }) => JSON.stringify(body.registrations))).size, 1)
  const work = await db.collection('system.profile').find({ ts: { $gte: since }, ns: /\.(accounts|characters|ship_custody|mail_outbox|ship_terminal_outcomes)$/ }).toArray()
  assert.equal(work.length, 11)
  assert.ok(work.every(({ planSummary }) => !/COLLSCAN/.test(planSummary)))
  // The week reads its own days, not all accounts.
  assert.ok(work.find(({ command }) => command.pipeline?.some(stage => stage.$group?._id?.$dateTrunc)).keysExamined <= 75)
})
