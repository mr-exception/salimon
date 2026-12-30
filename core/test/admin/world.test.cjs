const assert = require('node:assert/strict')
const { randomBytes, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { migrateAdmin } = require('../../dist/admin/migrate')
const { hashToken } = require('../../dist/auth/tokens')
const { newCharacter } = require('../online/cargo-fixture.cjs')
const { online } = require('../online/fixture.cjs')
const { adminCore } = require('./fixture.cjs')
const { insertRecords, planetFrame, starterRecords } = require('./records.cjs')

const survival = { hunger: 1_944_000, fatigue: 3_888_000, health: 150, activeTicks: 0, starvationTicks: 0, recoveryTicks: 0, offlineAtMs: 0 }
const recent = reading => { assert.ok(Date.now() - Date.parse(reading.observedAt) < 10_000); const { observedAt, ...rest } = reading; return rest }

test('stored characters and ships show what they are, and what nobody can know now', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core
  const { page } = await core.member('ada', 'viewer')
  await db.collection('accounts').insertOne({ _id: 'account-1', username: 'Morgan', usernameKey: 'morgan', emailKey: 'm@example.test', status: 'active', createdAt: new Date() })
  const home = await starterRecords({ runId: 'run-home', accountId: 'account-1', run: { vitals: survival, exposure: { radiation: '25/2', poison: '0/1' } } })
  const away = await starterRecords({ runId: 'run-away', accountId: 'account-gone' })
  const dead = await starterRecords({ runId: 'run-dead', accountId: 'account-1', run: { status: 'dead' } })
  Object.assign(dead, { ship_custody: undefined, spawn_bindings: undefined })
  const broken = await starterRecords({ runId: 'run-odd', accountId: 'account-2' })
  broken.ship_custody.state.modules = {}
  await insertRecords(db, [home, away, dead, broken])
  await db.collection('presence_records').insertOne({ _id: 'run-away', version: 1, revision: 3, regionId: 'r', state: 'online', sessionId: 'secret-session' })
  await db.collection('character_terminal_outcomes').insertOne({ _id: 'run-dead', version: 1, cause: 'crash', podId: 'pod-of-run-dead', tick: { fence: 1, tick: '5' }, revision: 2 })
  await db.collection('ship_terminal_outcomes').insertOne({ _id: 'ship-of-run-dead', version: 1, regionId: 'r', wreckId: 'wreck:1', source: 'secret-source', lostStorage: 'secret-storage' })
  await db.collection('wreck_custody').insertOne({ _id: 'wreck:1', version: 1, shipId: 'ship-of-run-dead', regionId: 'r', pose: planetFrame([1, 2, 3]), parts: ['secret-part'], expiry: { tick: { fence: 1, tick: '9' } } })
  await db.collection('character_ship_ownership').insertOne({ _id: 'ship-nowhere', version: 1, runId: 'run-nowhere' })
  const names = ['characters', 'ship_custody', 'stasis_pods', 'presence_records'], snapshot = async () => JSON.stringify(await Promise.all(names.map(name => db.collection(name).find().sort({ _id: 1 }).toArray())))
  const before = await snapshot()

  const { items } = (await page.get('characters')).body
  assert.deepEqual(items.map(({ id, username, status, deathCause }) => [id, username, status, deathCause]),
    [['run-away', null, 'alive', null], ['run-dead', 'Morgan', 'dead', 'crash'], ['run-home', 'Morgan', 'alive', null], ['run-odd', null, 'alive', null]])
  assert.ok(items.every(({ presence }) => presence.state === 'unavailable'))
  const ids = async path => (await page.get(path)).body.items.map(({ id }) => id)
  assert.deepEqual(await ids('characters?status=dead'), ['run-dead'])
  assert.deepEqual(await ids('characters?status=alive&id=run-h'), ['run-home'])

  const one = (await page.get('characters/run-home')).body
  assert.deepEqual([one.podId, one.shipId, one.death], ['pod-of-run-home', 'ship-of-run-home', null])
  assert.deepEqual(recent(one.place), { state: 'known', source: 'durable', value: { kind: 'planet-fixed', regionId: 'starter-region', supportId: 'planet-1', position: [1.25, 2.5, -3.0000000001] } })
  assert.deepEqual(recent(one.condition), { state: 'known', source: 'durable', value: { health: 150, hunger: .5, fatigue: 1, radiation: 12.5, poison: 0 } })
  // Its record says online, but no world is there to ask. The place of its last exit must not look like the present one.
  const lost = (await page.get('characters/run-away')).body
  assert.deepEqual([lost.presence, lost.place, lost.condition], Array(3).fill({ state: 'unavailable' }))
  const gone = (await page.get('characters/run-dead')).body
  assert.deepEqual([gone.death, gone.podId, gone.condition, gone.place.state], [{ cause: 'crash', podId: 'pod-of-run-dead' }, null, { state: 'unknown' }, 'known'])
  // No condition was stored, so none is made up.
  assert.deepEqual((await page.get('characters/run-odd')).body.condition, { state: 'unknown' })

  assert.deepEqual((await page.get('ships')).body.items.map(({ id, status, wreckId }) => [id, status, wreckId]), [['ship-nowhere', 'missing', null], ['ship-of-run-away', 'active', null],
    ['ship-of-run-dead', 'lost', 'wreck:1'], ['ship-of-run-home', 'active', null], ['ship-of-run-odd', 'active', null]])
  assert.deepEqual(await ids('ships?status=lost'), ['ship-of-run-dead'])
  assert.deepEqual(await ids('ships?status=active&id=ship-of-run-h'), ['ship-of-run-home'])
  const first = (await page.get('ships?status=active&limit=1')).body
  assert.deepEqual(await ids('ships?status=active&cursor=' + first.nextCursor), ['ship-of-run-home', 'ship-of-run-odd'])
  const ship = (await page.get('ships/ship-of-run-home')).body
  assert.deepEqual([ship.status, ship.characterId, ship.podIds, ship.place, ship.motion, ship.wreck], ['active', 'run-home', ['pod-of-run-home'], { state: 'unavailable' }, { state: 'unavailable' }, null])
  assert.deepEqual(ship.systems.value.modules.core, { condition: 1000, maximum: 1000, status: 'normal', levels: {} })
  assert.ok(ship.systems.value.capacityJ > 0 && ship.systems.source === 'durable')
  assert.deepEqual((await page.get('ships/ship-of-run-odd')).body.systems, { state: 'unknown' })
  const wreck = (await page.get('ships/ship-of-run-dead')).body
  assert.deepEqual([wreck.status, wreck.place, wreck.systems, wreck.wreck.removed, wreck.wreck.place.position], ['lost', null, null, true, [1, 2, 3]])
  assert.equal((await page.get('ships/ship-nowhere')).body.status, 'missing')

  for (const path of ['characters/nobody', 'ships/nothing', 'ships/wreck:1']) assert.equal((await page.get(path)).status, 404)
  for (const query of ['status=ghost', 'id=a', 'id=run*', 'sort=status', 'status[$ne]=dead', 'account=1']) for (const path of ['characters?', 'ships?']) assert.equal((await page.get(path + query)).status, 400, path + query)
  for (const path of ['characters', 'characters/run-home', 'ships', 'ships/ship-of-run-home']) assert.equal((await core.browser().request('GET', '/admin/' + path)).status, 401, path)
  assert.doesNotMatch(JSON.stringify([items, one, lost, gone, ship, wreck]), /secret|actor|craftingGrants|inventory/)
  assert.equal(await snapshot(), before)
})

test('long lists of characters and ships read little more than a page', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core
  const { page } = await core.member('ada', 'viewer')
  const many = Array.from({ length: 2000 }, (_, number) => String(number).padStart(5, '0'))
  await db.collection('characters').insertMany(many.map((n, at) => ({ _id: 'run-' + n, version: 1, accountId: 'account-' + n, status: at % 5 ? 'dead' : 'alive', ownedShipId: 'ship-' + n })))
  await db.collection('character_ship_ownership').insertMany(many.map(n => ({ _id: 'ship-' + n, version: 1, runId: 'run-' + n })))
  await db.collection('ship_custody').insertMany(many.map(n => ({ _id: `["r","ship-${n}"]`, regionId: 'r', shipId: 'ship-' + n })))
  await db.collection('stasis_pods').insertMany(many.map((n, at) => ({ _id: 'pod-' + n, shipId: 'ship-' + n, status: at % 5 ? 'destroyed' : 'functional' })))
  await db.command({ profile: 2 })
  for (const path of ['characters?', 'characters?status=alive', 'characters?id=run-0', 'ships?', 'ships?status=active', 'ships?status=active&id=ship-0', 'inventories?', 'inventories?owner=ship', 'stasis-pods?', 'stasis-pods?status=functional']) {
    const { nextCursor } = (await page.get(path)).body, since = new Date()
    assert.equal((await page.get(`${path}&cursor=${nextCursor}`)).body.items.length, 25, path)
    for (const { ns, docsExamined, keysExamined, hasSortStage, planSummary } of await db.collection('system.profile').find({ ts: { $gte: since }, op: 'query' }).toArray()) {
      if (/\.(admin_staff|system\.profile)$/.test(ns)) continue
      assert.ok(docsExamined <= 52 && keysExamined <= 80 && !hasSortStage && !/COLLSCAN/.test(planSummary), `${path}: ${ns} ${planSummary} ${keysExamined} keys, ${docsExamined} documents`)
    }
  }
  await db.command({ profile: 0 })
})

test('a running world gives its own values, and the administration does not stop it', { timeout: 60_000 }, async t => {
  const world = await online(t), key = () => randomBytes(32).toString('base64')
  await migrateAdmin(world.config)
  Object.assign(world.env, { ADMIN_ENABLED: 'true', ADMIN_ORIGIN: 'https://backoffice.example.test', ADMIN_ABUSE_KEY: key(), ADMIN_CSRF_KEY: key(), ADMIN_MFA_KEY: key() })
  // A session without the sign-in, which would ask a service on the internet about the password.
  const token = randomBytes(32).toString('base64url'), staffId = randomUUID(), later = new Date(Date.now() + 3_600_000)
  await world.db.collection('admin_staff').insertOne({ _id: staffId, name: 'ada', role: 'viewer', status: 'active', createdAt: new Date(), revision: 0 })
  await world.db.collection('admin_sessions').insertOne({ _id: randomUUID(), tokenHash: hashToken(token), staffId, stage: 'active', createdAt: new Date(), verifiedAt: new Date(), expiresAt: later, endsAt: later })
  const core = await world.start(), { client, runId, shipId } = await newCharacter(core, await world.account('Pilot'))
  const get = async path => {
    const response = await fetch(core.url.replace(/^ws(.*)\/api.*/, 'http$1/api/v1/admin/') + path, { headers: { cookie: '__Host-salimon-admin=' + token, 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.7' } })
    assert.equal(response.status, 200, path)
    return response.json()
  }
  const online_ = reading => reading.value === 'online'
  let one = await get('characters/' + runId)
  if (!online_(one.presence)) {
    await client.ask({ kind: 'enter' })
    await client.see(({ self }) => self)
    one = await get('characters/' + runId)
  }
  assert.deepEqual(recent(one.presence), { state: 'known', source: 'live', value: 'online' })
  const { position: { offsets } } = client.last().entities.find(({ id }) => id === runId)
  assert.deepEqual([one.place.source, one.place.value.position.map(String)], ['live', offsets])
  assert.deepEqual(recent(one.condition), { state: 'known', source: 'live', value: { ...one.condition.value, health: client.last().self.vitals.health } })
  assert.deepEqual(recent((await get('dashboard')).connected), { state: 'known', source: 'live', value: 1 })
  const ship = await get('ships/' + shipId)
  assert.deepEqual([recent(ship.motion), ship.door.value, ship.systems.source], [{ state: 'known', source: 'live', value: { status: 'landed', velocityMps: [0, 0, 0] } }, 'open', 'live'])
  assert.equal((await get('ships')).items.find(({ id }) => id === shipId).motion.value, 'landed')

  const tick = () => BigInt(Object.values(core.simulation.metrics())[0].tick), started = tick(), began = performance.now()
  await Promise.all(Array.from({ length: 6 }, () => get('ships/' + shipId)))
  await new Promise(resolve => setTimeout(resolve, 500))
  const expected = (performance.now() - began) * 60 / 1000
  assert.ok(Number(tick() - started) > expected * .7, 'The world kept its pace')

  client.ws.close()
  await client.closed
  for (let left = 50; (await get('characters/' + runId)).presence.value === 'online'; left--) {
    assert.ok(left, 'The lost connection was not noticed')
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal((await get('characters/' + runId)).presence.value, 'disconnected')
  assert.deepEqual(recent((await get('dashboard')).connected), { state: 'known', source: 'live', value: 0 })
})
