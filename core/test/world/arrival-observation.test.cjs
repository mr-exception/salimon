const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openWorldCatalog } = require('../../dist/world/catalog.js')
test('authorized observers share immutable arrival identity and scoped persisted outcrop deltas', async t => {
  const { fixture, command } = require('../characters/fixture.cjs')
  const { openArrivalObservation } = require('../../dist/world/arrival-observation')
  const { shipKey } = require('../../dist/ship/ship-custody')
  const { worldEpochAfterTicks } = require('../../dist/world/epoch')
  const { QualificationRegion, seedQualificationRegion } = require('../../dist/checkpoint-qualification/region')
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
  const region = 'outpost'
  let now = 0
  await seedQualificationRegion(db, region, now)
  let owner = new QualificationRegion(db, region, () => now)
  let sample = await owner.recover()
  assert.equal(sample.kind, 'active')
  const admissible = (id, account) => ({ ...command(id, account), tick: { tick: sample.tick, fence: sample.fence } })
  const scanner = db.collection('fixture_scanner_visibility')
  await scanner.insertMany([
    { _id: 'account-a', region, siteId, visible: [id, id] },
    { _id: 'account-b', region, siteId, visible: [id, other] },
  ])
  const makeReader = catalog => openArrivalObservation(db, catalog, {
    async authorize(context, observedSiteId, session) {
      assert.ok(session.inTransaction())
      assert.equal(observedSiteId, siteId)
      if (context.tick.fence !== sample.fence || context.tick.tick !== sample.tick ||
          !await owner.verifyFixtureRead(context.regionId, sample, session)) return null
      const scan = await scanner.findOne({ _id: context.accountId, region: context.regionId, siteId }, { session })
      if (!scan) return null
      // The isolated clock starts at the published TT epoch. Only the qualified owner can advance it.
      return { epoch: worldEpochAfterTicks(source.referenceEpoch, sample.tick), visibleOutcropIds: scan.visible }
    },
  })
  const firstReader = makeReader(catalog)
  const secondReader = makeReader(await openWorldCatalog())
  await assert.rejects(firstReader.read(admissible('observe', 'denied'), publication, bodyId), /not authorized/)
  const first = await firstReader.read(admissible('a'), publication, bodyId)
  const second = await secondReader.read(admissible('b', 'account-b'), publication, bodyId)
  assert.deepEqual(first.site, second.site)
  assert.deepEqual(first.outcrops, [second.outcrops[0]])
  assert.equal(first.outcrops[0].remainingGrams, 498766)
  assert.equal(second.outcrops[1].remainingGrams, 500000)
  const oldRequest = admissible('old')
  now = 500
  sample = await owner.pulse()
  assert.equal(sample.kind, 'active')
  const moved = await secondReader.read(admissible('advanced', 'account-b'), publication, bodyId)
  assert.deepEqual(moved.site, first.site)
  assert.notDeepEqual(moved.bodyOriginM, first.bodyOriginM)
  await assert.rejects(secondReader.read(oldRequest, publication, bodyId), /not authorized/)

  const preHandoff = admissible('old-owner')
  now = 3000
  const successor = new QualificationRegion(db, region, () => now)
  const recovered = await successor.recover()
  assert.equal(recovered.kind, 'active')
  await assert.rejects(firstReader.read(preHandoff, publication, bodyId), /not authorized/)
  owner = successor
  sample = recovered
  assert.deepEqual((await firstReader.read(admissible('new-owner'), publication, bodyId)).site, first.site)
  await records.updateOne({ _id: delta._id }, { $set: { 'publication.revision': 'stale' } })
  await assert.rejects(secondReader.read(admissible('stale'), publication, bodyId), /Invalid arrival depletion/)
  await records.replaceOne({ _id: delta._id }, { ...delta, removedGrams: 500001 })
  await assert.rejects(secondReader.read(admissible('overflow'), publication, bodyId), /Invalid arrival depletion/)
  assert.equal((await records.findOne({ _id: delta._id })).removedGrams, 500001)
})
