const assert = require('node:assert/strict')
const { test } = require('node:test')
const { startPodPower } = require('../../dist/characters/pod-power')
const { freshEquipment } = require('../../dist/crafting/equipment')
const { liveWorld } = require('../../dist/online/observation')
const { adminCore } = require('./fixture.cjs')
const { insertRecords, starterRecords } = require('./records.cjs')

const names = ['characters', 'ship_custody', 'stasis_pods', 'spawn_bindings', 'transfer_invitations']

test('inventories count items, tell gear apart and keep the units', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { db } = core
  const { page } = await core.member('ada', 'viewer')
  const home = await starterRecords({ runId: 'run-home', accountId: 'account-1', items: { mineral: 7, 'gathering-tool': 1 } })
  home.characters.carried.inventory.equipment = freshEquipment()
  home.characters.carried.inventory.equipment.instances.push({ id: 'gear:0:used-up', definitionId: 'module:poison:t1', remaining: '0/1', location: { kind: 'destroyed' } })
  const dead = await starterRecords({ runId: 'run-dead', accountId: 'account-1', run: { status: 'dead' }, items: {} })
  Object.assign(dead, { ship_custody: undefined, spawn_bindings: undefined })
  const odd = await starterRecords({ runId: 'run-odd', accountId: 'account-2', items: { 'no-such-item': 3 } })
  await insertRecords(db, [home, dead, odd])
  const snapshot = async () => JSON.stringify(await Promise.all(names.map(name => db.collection(name).find().sort({ _id: 1 }).toArray()))), before = await snapshot()

  const { items } = (await page.get('inventories')).body
  assert.deepEqual(items.map(({ id, characterId, shipId }) => [id, characterId, shipId]), [['character:run-home', 'run-home', null], ['character:run-odd', 'run-odd', null]])
  assert.deepEqual(items[0].containers.map(({ id, kind, load: { value, source } }) => [id, kind, value, source]),
    [['carried:run-home', 'carried', { grams: 8000, slots: 3, capacityGrams: 10_000, capacitySlots: 12 }, 'durable']])
  // An unknown item has no weight, so nothing is claimed about the whole load.
  assert.deepEqual(items[1].containers[0].load, { state: 'unknown' })
  const ships = (await page.get('inventories?owner=ship&id=ship-of-run-h')).body.items
  assert.deepEqual(ships.map(({ id, characterId, shipId }) => [id, characterId, shipId]), [['ship:ship-of-run-home', 'run-home', 'ship-of-run-home']])

  const one = (await page.get('inventories/character:run-home')).body, { value } = one.containers[0].contents
  assert.deepEqual([one.accountId, one.characterStatus], ['account-1', 'alive'])
  assert.deepEqual(value.items, [{ itemId: 'gathering-tool', name: 'Gathering tool', count: 1, gramsPerItem: 1000, grams: 1000, slots: 1 },
    { itemId: 'mineral', name: 'Banded mineral', count: 7, gramsPerItem: 1000, grams: 7000, slots: 2 }])
  assert.deepEqual(value.gear.map(({ definitionId, grams, condition, location, suitId }) => [definitionId, grams, condition, location, suitId]),
    [['suit:basic', 3000, 1000, 'equipped', null], ['module:temperature:t1', 500, 1000, 'installed', value.gear[0].id]])
  assert.deepEqual((await page.get('inventories/character:run-dead')).body.containers[0].contents.value.items, [])
  const cargo = (await page.get('inventories/ship:ship-of-run-home')).body
  assert.deepEqual([cargo.characterId, cargo.containers.map(({ id, kind }) => [id, kind])], ['run-home', [['cargo:ship-of-run-home', 'cargo']]])
  assert.deepEqual(cargo.containers[0].contents.value.items.reduce((sum, { grams }) => sum + grams, 0), cargo.containers[0].contents.value.grams)
  // The ship of the dead has no custody any more.
  for (const id of ['ship:ship-of-run-dead', 'character:nobody', 'run-home', 'account:account-1', 'character:']) assert.equal((await page.get('inventories/' + id)).status, 404, id)
  for (const query of ['owner=wreck', 'owner=', 'id=ab', 'status=dead', 'sort=grams']) assert.equal((await page.get('inventories?' + query)).status, 400, query)
  assert.equal((await core.browser().request('GET', '/admin/inventories')).status, 401)
  assert.doesNotMatch(JSON.stringify([items, one, cargo]), /destroyed|actor|craftingGrants|revision|generation/)
  assert.equal(await snapshot(), before)
})

test('pods show who may use them, who is inside and what state they are in', { timeout: 40_000 }, async t => {
  let world = null
  const core = await adminCore(t, { live: () => world }), { db } = core
  const { page } = await core.member('ada', 'viewer')
  const home = await starterRecords({ runId: 'run-home', accountId: 'account-1' })
  const worn = await starterRecords({ runId: 'run-worn', accountId: 'account-2' })
  const { rating } = worn.stasis_pods.power
  worn.stasis_pods.power = { ...startPodPower('pod-of-run-worn', rating), durability: 0, operational: false, failure: { podId: 'pod-of-run-worn', runId: 'run-before', tick: '7', cause: 'wear' } }
  const gone = await starterRecords({ runId: 'run-gone', accountId: 'account-3', run: { status: 'dead' } })
  Object.assign(gone, { ship_custody: undefined, spawn_bindings: { ...gone.spawn_bindings, active: false }, stasis_pods: { ...gone.stasis_pods, status: 'destroyed' } })
  const old = await starterRecords({ runId: 'run-old', accountId: 'account-4' })
  delete old.stasis_pods.power
  await insertRecords(db, [home, worn, gone, old])
  await db.collection('transfer_invitations').insertOne({ _id: 'run-home', verifier: 'secret-verifier', status: 'issued', proposal: { id: 'secret-proposal' }, expiresAt: new Date(Date.now() + 60_000) })
  const snapshot = async () => JSON.stringify(await Promise.all(names.map(name => db.collection(name).find().sort({ _id: 1 }).toArray()))), before = await snapshot()

  const { items } = (await page.get('stasis-pods')).body
  assert.deepEqual(items.map(({ id, status, characterId }) => [id, status, characterId]), [['pod-of-run-gone', 'destroyed', null], ['pod-of-run-home', 'functional', 'run-home'],
    ['pod-of-run-old', 'functional', 'run-old'], ['pod-of-run-worn', 'functional', 'run-worn']])
  assert.deepEqual((await page.get('stasis-pods?status=destroyed')).body.items.map(({ id }) => id), ['pod-of-run-gone'])

  const pod = async id => (await page.get('stasis-pods/' + id)).body, own = await pod('pod-of-run-home')
  assert.deepEqual([own.accountId, own.shipId, own.occupant, own.place.value.kind], ['account-1', 'ship-of-run-home', { state: 'unavailable' }, 'ship-local'])
  assert.deepEqual([own.condition.source, own.condition.value.powered, own.condition.value.failure], ['durable', true, null])
  assert.equal(own.condition.value.condition, own.condition.value.maximum)
  const broken = (await pod('pod-of-run-worn')).condition.value
  assert.deepEqual([broken.condition, broken.powered, broken.failure], [0, false, { characterId: 'run-before', cause: 'wear' }])
  const destroyed = await pod('pod-of-run-gone')
  assert.deepEqual([destroyed.status, destroyed.characterId, destroyed.occupant, destroyed.condition], ['destroyed', null, null, null])
  assert.deepEqual((await pod('pod-of-run-old')).condition, { state: 'unknown' })

  const power = { ...startPodPower('pod-of-run-home', rating), durability: Math.floor(rating.maximumDurability / 2) }
  world = liveWorld({ avatars: {}, ships: { 'ship-of-run-home': { frame: home.characters.frame } }, machines: { 'ship-of-run-home': { machines: { pod: {
    power, upgrade: { levels: {}, commissioning: null }, occupant: { runId: 'run-home', presence: 'offline' } } } } } }, 1, new Date())
  const live = await pod('pod-of-run-home')
  assert.deepEqual([live.occupant.source, live.occupant.value], ['live', { characterId: 'run-home', presence: 'offline' }])
  assert.ok(live.condition.source === 'live' && live.condition.value.condition < own.condition.value.condition)
  // A world that does not run this ship says nothing about its pod.
  assert.deepEqual((await pod('pod-of-run-worn')).occupant, { state: 'unknown' })

  assert.equal((await page.get('stasis-pods/none')).status, 404)
  for (const query of ['status=occupied', 'id=a', 'verifier=x']) assert.equal((await page.get('stasis-pods?' + query)).status, 400, query)
  assert.equal((await core.browser().request('GET', '/admin/stasis-pods')).status, 401)
  assert.doesNotMatch(JSON.stringify([items, own, broken, destroyed, live]), /secret/)
  assert.equal(await snapshot(), before)
})
