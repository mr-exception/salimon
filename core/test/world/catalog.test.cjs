const assert = require('node:assert/strict')
const { test } = require('node:test')
const { openWorldCatalog } = require('../../dist/world/catalog.js')

test('compiled Core opens the pinned catalog and samples the archived arrival and ephemeris', async () => {
  const catalog = await openWorldCatalog()
  const expected = {
    revision: 'awakening-world-v1',
    worldDigest: 'e2bfc551786763078fbe8f48dff0cd71813da7786eb39a6906ba19541fd87bef',
    motionDigest: '60aa4ab68e422d640ee0dfed0f8698698e426a936ba314762694f6af6cd6a781',
  }
  assert.deepEqual(catalog.publication(), expected)
  const source = catalog.requireSource(expected)
  assert.equal(source.arrival.bodyId, 'salimon-fiction:awakening.s000000.p00')
  assert.deepEqual(source.sample(source.referenceEpoch).originM, [64_650_767_993.100555, 0, 0])
  assert.deepEqual(source.terrain.surfacePointM(source.arrival.shipTangentXZMetres), [0, source.terrain.radiusM, 0])
  assert.notDeepEqual(source.sampleTtOffsetS(60), source.sampleTtOffsetS(0))
  assert.throws(() => source.sampleTtOffsetS(Infinity), /Invalid Vesper TT offset/)

  source.arrival.shipTangentXZMetres[0] = 20
  source.referenceEpoch.day = 0
  const next = (await openWorldCatalog()).requireSource(expected)
  assert.deepEqual(next.arrival.shipTangentXZMetres, [0, 0])
  assert.equal(catalog.requireSource(expected).referenceEpoch.day, 20454)
  for (const field of Object.keys(expected)) {
    assert.throws(() => catalog.requireSource({ ...expected, [field]: 'mismatch' }), /publication mismatch/)
  }
  assert.throws(() => catalog.requireSource(null), /publication mismatch/)
})

test('independent catalog consumers keep one authored site and exact stored anchors across TT epochs', async () => {
  const { BSON } = require('mongodb')
  const { resolveArrivalSite } = require('../../dist/world/arrival-site')
  const first = await openWorldCatalog()
  const second = await openWorldCatalog()
  const reference = first.publication()
  const source = first.requireSource(reference)
  const epoch = source.referenceEpoch
  const bodyId = source.arrival.bodyId
  const now = resolveArrivalSite(first, reference, bodyId, epoch)
  const later = resolveArrivalSite(second, reference, bodyId, { ...epoch, nanos: epoch.nanos + 1000000000 })
  assert.equal(now.site.id, 'site:salimon-fiction:awakening.s000000.p00:arrival')
  assert.deepEqual(BSON.deserialize(BSON.serialize(now.site)), later.site)
  assert.notDeepEqual(now.bodyOriginM, later.bodyOriginM)
  assert.deepEqual(now.site.shipSurface.tangentXZMetres, [0, 0])
  assert.deepEqual(now.site.travelerSurface.tangentXZMetres, [14, 0])
  assert.throws(() => resolveArrivalSite(first, reference, 'vesper', epoch), /Unknown canonical arrival body/)
  assert.throws(() => resolveArrivalSite(first, reference, bodyId, { ...epoch, scale: 'utc' }), /Invalid Vesper TT epoch/)
  assert.throws(() => resolveArrivalSite(first, { ...reference, worldDigest: 'other' }, bodyId, epoch), /publication mismatch/)
})

test('ship-local geometry round-trips a rotated inertial pose and refuses another frame or ship', () => {
  const { shipLocalGeometry } = require('../../dist/world/ship-local')
  const geometry = shipLocalGeometry('test-ship', {
    version: 1, kind: 'open-space', regionId: 'system', supportId: 'inertial', gravityModelId: 'fixture-gravity',
    position: [100, -20, 4], orientation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
    velocity: [15, 2, 0], angularVelocity: [0, 0, 0.01],
  })
  const anchor = { version: 1, kind: 'ship-local', regionId: 'system', supportId: 'test-ship', position: [2, 3, 5] }
  const point = geometry.toInertial(anchor)
  const near = (actual, expected) => assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) < 1e-12))
  near(point.positionM, [97, -18, 9])
  near(geometry.toLocal(point).position, anchor.position)
  assert.throws(() => geometry.toInertial({ ...anchor, supportId: 'another-ship' }), /another support/)
  assert.throws(() => geometry.toLocal({ ...point, frameId: 'unknown' }), /inertial point/)
  assert.throws(() => geometry.toLocal({ ...point, positionM: [0, NaN, 0] }), /inertial point/)
})

test('shared TT uses exact 60 Hz tick units across days and rejects unsupported elapsed coordinates', () => {
  const { worldEpochAfterTicks } = require('../../dist/world/epoch')
  const nearMidnight = { scale: 'tt', day: -1, nanos: 86_399_990_000_000 }
  assert.deepEqual(worldEpochAfterTicks(nearMidnight, '1'), { scale: 'tt', day: 0, nanos: 6_666_666 })
  assert.deepEqual(worldEpochAfterTicks(nearMidnight, '60'), { scale: 'tt', day: 0, nanos: 990_000_000 })
  assert.throws(() => worldEpochAfterTicks(nearMidnight, '-1'), /Invalid world epoch/)
  assert.throws(() => worldEpochAfterTicks({ ...nearMidnight, day: 3_000_000 }, '60'), /outside publication range/)
})
