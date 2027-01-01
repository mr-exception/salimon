const assert = require('node:assert/strict')
const { test } = require('node:test')
const { dashboardReader } = require('../../dist/admin/dashboard')
const { starterSiteKeys } = require('../../dist/characters/canonical-starter-allocation')
const { openCelestialCatalog } = require('../../dist/world/catalog')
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
  const read = dashboardReader(failing, () => null, health, async () => [])
  const all = await read({}, permissionsOf('viewer'))
  assert.deepEqual([all.accounts, all.registrations, all.ships.state, all.mail.state], [{ state: 'unavailable' }, { state: 'unavailable' }, 'known', 'known'])
  const some = await read({}, ['dashboard.read', 'ships.read'])
  assert.deepEqual([some.ships.state, some.accounts, some.registrations, some.characters, some.connected, some.mail, some.startingSites, some.health], ['known', null, null, null, null, null, null, null])
})

test('many looks cost one read, and each read stays in its index', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core, { page } = await core.member('ada', 'viewer')
  await db.collection('accounts').insertMany(Array.from({ length: 3000 }, (_, number) => account(number, today - number * day / 10)))
  await db.command({ profile: 2 })
  const since = new Date(), answers = await Promise.all(Array.from({ length: 8 }, () => page.get('dashboard?days=7')))
  await db.command({ profile: 0 })
  assert.equal(new Set(answers.map(({ body }) => JSON.stringify(body.registrations))).size, 1)
  const work = await db.collection('system.profile').find({ ts: { $gte: since }, ns: /\.(accounts|characters|ship_custody|mail_outbox|ship_terminal_outcomes|starter_site_reservations)$/ }).toArray()
  assert.equal(work.length, 12)
  assert.ok(work.every(({ planSummary }) => !/COLLSCAN/.test(planSummary)))
  // The week reads its own days, not all accounts.
  assert.ok(work.find(({ command }) => command.pipeline?.some(stage => stage.$group?._id?.$dateTrunc)).keysExamined <= 75)
})

test('the sites left for new runs are those without a reservation under either of its keys', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core, { page } = await core.member('ada', 'viewer')
  const [{ id, regionId, siteIds }] = (await openCelestialCatalog()).startingPlanets
  const reservations = db.collection('starter_site_reservations'), keys = site => starterSiteKeys(id, regionId, site)
  const figures = async () => {
    core.pass(11_000)
    const { startingSites } = (await page.get('dashboard')).body, { value: { planets, more, ...total } } = startingSites
    assert.deepEqual([planets, more, startingSites.source], [[{ id, ...total }], false, 'durable'])
    // Who has which site stays in Core.
    assert.ok(!siteIds.some(site => JSON.stringify(startingSites).includes(site)))
    return [total.published, total.reserved, total.unreserved]
  }
  assert.equal(siteIds.length, 16)
  assert.deepEqual(await figures(), [16, 0, 16])
  const [canonical, regional] = siteIds.map(keys)
  // An old key, a new one, both for one site, and one that is not published.
  await reservations.insertMany([{ _id: regional[1], shipId: 'a' }, { _id: canonical[0], shipId: 'b' }, { _id: canonical[1], shipId: 'b' }, { _id: 'elsewhere', shipId: 'c' }])
  assert.deepEqual(await figures(), [16, 2, 14])
  // A run that ended keeps its site, and the next one of the same account takes another.
  await db.collection('characters').insertMany([{ _id: 'dead', status: 'dead', accountId: '1' }, { _id: 'next', status: 'alive', accountId: '1' }])
  await reservations.insertOne({ _id: keys(siteIds[2])[0], shipId: 'd' })
  assert.deepEqual(await figures(), [16, 3, 13])
  await reservations.insertMany(siteIds.slice(3).map(site => ({ _id: keys(site)[0], shipId: site })))
  assert.deepEqual(await figures(), [16, 16, 0])
})

test('starting sites without a source are unavailable, and a long list keeps its totals', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core, health = async () => { throw Error('Not asked') }, may = ['world.read']
  const read = (planets, records = db) => dashboardReader(records, () => null, health, planets)({}, may).then(({ startingSites }) => startingSites)
  const planet = number => ({ id: 'planet-' + String(number).padStart(2, '0'), regionId: 'region-' + number, siteIds: ['one', 'two'] })
  assert.deepEqual(await read(async () => { throw Error('Unverified') }), { state: 'unavailable' })
  assert.deepEqual(await read(async () => [planet(1)], { collection: () => { throw Error('secret') } }), { state: 'unavailable' })
  // The same name of a site on another planet is another site.
  await db.collection('starter_site_reservations').insertOne({ _id: starterSiteKeys('planet-29', 'region-29', 'one')[0] })
  const { value } = await read(async () => Array.from({ length: 30 }, (_, number) => planet(number)))
  assert.deepEqual([value.published, value.reserved, value.unreserved, value.planets.length, value.more, value.planets[0]], [60, 1, 59, 25, true, { id: 'planet-29', published: 2, reserved: 1, unreserved: 1 }])
})
