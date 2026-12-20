const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openWorldCatalog } = require('../../dist/world/catalog.js')
test('authorized observers share immutable arrival identity and scoped persisted outcrop deltas', async t => {
  const { fixture, command } = require('../characters/fixture.cjs')
  const { openArrivalObservation } = require('../../dist/world/arrival-observation')
  const { shipKey } = require('../../dist/ship/ship-custody')
  const { db } = await fixture(t)
  const catalog = await openWorldCatalog()
  const publication = catalog.publication()
  const source = catalog.requireSource(publication)
  const bodyId = source.arrival.bodyId
  const id = 'salimon-start:awakening.p00.ice'
  const other = 'salimon-start:awakening.p00.iron'
  const siteId = `site:${bodyId}:arrival`
  const delta = { _id: shipKey(siteId, id), siteId, outcropId: id, publication, removedGrams: 1234 }
  const records = db.collection('world_outcrop_depletion')
  await records.insertOne(delta)
  const makeReader = catalog => openArrivalObservation(db, catalog, {
    async authorize(context, observedSiteId, session) {
      assert.ok(session.inTransaction())
      assert.equal(observedSiteId, siteId)
      if (context.accountId === 'denied') return null
      return { epoch: source.referenceEpoch, visibleOutcropIds: context.accountId === 'account-a' ? [id, id] : [id, other] }
    },
  })
  const firstReader = makeReader(catalog)
  const secondReader = makeReader(await openWorldCatalog())
  await assert.rejects(firstReader.read(command('observe', 'denied'), publication, bodyId), /not authorized/)
  const first = await firstReader.read(command('a'), publication, bodyId)
  const second = await secondReader.read(command('b', 'account-b'), publication, bodyId)
  assert.deepEqual(first.site, second.site)
  assert.deepEqual(first.outcrops, [second.outcrops[0]])
  assert.equal(first.outcrops[0].remainingGrams, 498766)
  assert.equal(second.outcrops[1].remainingGrams, 500000)
  await records.updateOne({ _id: delta._id }, { $set: { 'publication.revision': 'stale' } })
  await assert.rejects(secondReader.read(command('stale'), publication, bodyId), /Invalid arrival depletion/)
  await records.replaceOne({ _id: delta._id }, { ...delta, removedGrams: 500001 })
  await assert.rejects(secondReader.read(command('overflow'), publication, bodyId), /Invalid arrival depletion/)
  assert.equal((await records.findOne({ _id: delta._id })).removedGrams, 500001)
})
