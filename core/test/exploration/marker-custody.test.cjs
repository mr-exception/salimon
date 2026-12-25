const assert = require('node:assert/strict')
const { test } = require('node:test')
const { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } = require('../../dist/crafting/catalog')
const { removeCountItem } = require('../../dist/crafting/resourceInventory')
const { MARKER_KIT_ID } = require('../../dist/crafting/scoutFabricator')
const { openFieldMarkers } = require('../../dist/exploration/marker-custody')
const { openItemCustody } = require('../../dist/ship/item-custody')
const { shipTransaction } = require('../../dist/ship/ship-custody')
const { OperationRejected } = require('../../dist/simulation/critical-operations')
const { starterWorldPublication, supersededStarterPublications } = require('../../dist/world/catalog')
const { fixture } = require('../characters/fixture.cjs')

const regionId = 'zone', tick = { fence: 1, tick: '5' }
const at = x => ({ version: 1, kind: 'planet-fixed', regionId, supportId: 'planet', position: [x, 100, 0] })
const binding = name => ({ characterId: name, actorId: 'actor-' + name, regionId, shipId: 'ship-of-' + name })
const refused = (work, message) => assert.rejects(work, error => error instanceof OperationRejected && message.test(error.message))

async function custody(t, people) {
  const { db } = await fixture(t)
  await db.collection('characters').insertMany(Object.entries(people).map(([name, kits]) => ({ _id: name, actorId: 'actor-' + name, status: 'alive',
    carried: { regionId, shipId: 'ship-of-' + name, revision: 0,
      inventory: { capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items: kits ? { [MARKER_KIT_ID]: kits } : {} } } })))
  // Two transactions cannot both create one collection.
  await db.createCollection('field_markers')
  const markers = openFieldMarkers(db, regionId, starterWorldPublication), items = openItemCustody(db)
  const transact = work => db.client.withSession(session => session.withTransaction(() => work(session), shipTransaction))
  const records = db.collection('field_markers')
  const kits = async name => (await db.collection('characters').findOne({ _id: name })).carried.inventory.items[MARKER_KIT_ID] ?? 0
  return { db, markers, transact, records, kits,
    all: () => transact(session => markers.all(session)),
    /** One kit leaves the load and stands in the ground, or neither happens. */
    deploy: (name, placeId, carriedRevision = 0, label = '') => transact(async session => {
      await items.rearrange(binding(name), carriedRevision, session, ({ inventory }) =>
        ({ inventory: removeCountItem(inventory, MARKER_KIT_ID, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG) }))
      return markers.place({ runId: name, placeId, name: label, frame: at(1) }, tick, session)
    }) }
}

test('one kit becomes one marker, and every refusal keeps both', async t => {
  const world = await custody(t, { a: 3, b: 1, c: 0 })
  const camp = await world.deploy('a', 'here', 0, ' Camp ')
  assert.deepEqual(camp, { markerId: 'marker:here', revision: 0, runId: 'a', name: 'Camp', frame: at(1) })
  assert.equal(await world.kits('a'), 2)
  assert.deepEqual(await world.all(), { 'marker:here': camp })
  // The spot is taken for its owner and for everyone else.
  await refused(world.deploy('a', 'here', 1), /already stands here/)
  await refused(world.deploy('b', 'here'), /already stands here/)
  await refused(world.deploy('c', 'there'), /Insufficient items/)
  await assert.rejects(world.deploy('a', 'there', 0), /Stale/)
  for (const name of ['x'.repeat(49), 'a\nb']) await refused(world.deploy('a', 'there', 1, name), /up to 48/)
  assert.deepEqual([await world.kits('a'), await world.kits('b'), await world.records.countDocuments()], [2, 1, 1])
  assert.equal((await world.deploy('a', 'there', 1)).name, 'Field marker')
})

test('of two players at one spot, one deploys and the other keeps the kit', async t => {
  const world = await custody(t, { a: 1, b: 1 })
  const race = await Promise.allSettled([world.deploy('a', 'here'), world.deploy('b', 'here')])
  assert.deepEqual(race.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
  assert.deepEqual([await world.kits('a') + await world.kits('b'), await world.records.countDocuments()], [1, 1])
})

test('only its character renames a marker, against the revision it saw', async t => {
  const world = await custody(t, { a: 1, b: 0 })
  const { markerId, frame } = await world.deploy('a', 'here')
  const rename = (runId, name, revision, id = markerId) => world.transact(session => world.markers.rename(runId, id, name, revision, session))
  await refused(rename('b', 'Mine', 0), /no such marker/)
  await refused(rename('a', 'Lost', 0, 'marker:elsewhere'), /no such marker/)
  await refused(rename('a', ' ', 0), /1 to 48/)
  await refused(rename('a', 'Early', 1), /changed meanwhile/)
  assert.deepEqual(await rename('a', ' North ridge ', 0), { markerId, revision: 1, runId: 'a', name: 'North ridge', frame })
  await refused(rename('a', 'Late', 0), /changed meanwhile/)
  // The marker outlives its character.
  await world.db.collection('characters').updateOne({ _id: 'a' }, { $set: { status: 'dead' } })
  assert.equal((await world.all())[markerId].name, 'North ridge')
})

test('a character deploys at most 256 markers, and an unknown record is refused', async t => {
  const world = await custody(t, { a: 2, b: 1 })
  const { markerId } = await world.deploy('a', 'first')
  const row = await world.records.findOne()
  await world.records.insertMany(Array.from({ length: 255 }, (_, index) => ({ ...row, _id: 'marker:old-' + index })))
  await refused(world.deploy('a', 'next', 1), /256/)
  assert.equal(await world.kits('a'), 1)
  await world.deploy('b', 'next')
  for (const change of [{ publication: { ...supersededStarterPublications[0] } }, { itemId: 'mineral' }, { version: 2 }, { frame: { ...row.frame, kind: 'ship-local' } }]) {
    await world.records.replaceOne({ _id: markerId }, { ...row, ...change })
    await assert.rejects(world.all(), /Invalid field marker/)
  }
})
