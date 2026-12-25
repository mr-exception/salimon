const assert = require('node:assert/strict')
const { test } = require('node:test')
const { MAX_FIELD_MARKS, MAX_VISITS, recordMark, recordRegionVisit } = require('../../dist/exploration/field-marks')
const { openStarterField } = require('../../dist/exploration/starter-field')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { openCharts } = require('../../dist/world/ground')

const mineral = 'starter-s000007:west:mineral'
async function zone() {
  const catalog = await openStarterCatalog()
  const { source } = catalog
  const ground = point => ({ version: 1, kind: 'planet-fixed', regionId: 'starter-s000007', supportId: source.arrival.bodyId,
    position: source.terrain.surfacePointM(point) })
  return { field: openStarterField(catalog), ground, source }
}

test('a spot keeps its identity across queries and heights, and a decimetre away is another one', async () => {
  const { field, ground } = await zone()
  const here = ground([-30, 14])
  assert.equal(field.placeId(here), (await zone()).field.placeId(structuredClone(here)))
  const raised = { ...here, position: here.position.map(value => value * (1 + 1e-9)) }
  assert.equal(field.placeId(raised), field.placeId(here))
  assert.notEqual(field.placeId(ground([-29.8, 14])), field.placeId(here))
  const { id, provenance, name, position } = field.mark(here, '', '')
  assert.deepEqual([id, provenance, name, position], ['mark:v1:' + field.placeId(here), 'personally-observed-estimate', 'Field location', here.position])
  assert.equal(field.mark(here, ' Camp ', ' By the rock ').note, 'By the rock')
  assert.equal(field.mark(here, 'Camp', 'By the rock').provenance, 'user-note')
})

test('only a published feature within 12 m can be inspected, with one identity from every side', async () => {
  const { field, ground } = await zone()
  const beside = [ground([-13, 12]), ground([-20, 23])].map(frame => field.mark(frame, '', 'Seen', mineral))
  assert.deepEqual(beside[0], beside[1])
  assert.deepEqual([beside[0].landmarkId, beside[0].provenance, beside[0].name, beside[0].position],
    [mineral, 'known-physical-source', 'Mineral outcrop', ground([-13, 23]).position])
  assert.deepEqual(field.landmarksNear(ground([-13, 12])).map(({ id }) => id), [mineral])
  assert.deepEqual(field.landmarksNear(ground([-30, 14])), [])
  assert.throws(() => field.mark(ground([-13, 10.9]), '', '', mineral), /inspection range/)
  assert.throws(() => field.mark(ground([-13, 23]), '', '', 'starter-s000007:nowhere'), /inspection range/)
})

test('cabins, other bodies, other regions and impossible positions are refused', async () => {
  const { field, ground } = await zone()
  const here = ground([0, 5])
  for (const forged of [{ kind: 'ship-local', supportId: 'scout', position: [0, 0, 0] }, { supportId: 'vesper' }, { regionId: 'elsewhere' },
    { position: [0, 0, 0] }, { position: [NaN, 1, 1] }, { position: [0, 1000, 0] }]) {
    const frame = { ...here, ...forged }
    for (const ask of [() => field.mark(frame, '', ''), () => field.visit(frame), () => field.placeId(frame), () => field.landmarksNear(frame)]) {
      assert.throws(ask, /known ground/)
    }
  }
  assert.equal(field.guidance({ ...here, kind: 'ship-local' }, here), null)
  for (const text of [['x'.repeat(49), ''], ['', 'x'.repeat(161)], ['line\nbreak', ''], [5, '']]) assert.throws(() => field.mark(here, ...text), /48 characters/)
})

test('a full notebook refuses new marks without losing any and still updates known ones', () => {
  const marks = Array.from({ length: MAX_FIELD_MARKS }, (_, index) => ({ id: 'mark:' + index, name: 'Old' }))
    .reduce(recordMark, [])
  assert.throws(() => recordMark(marks, { id: 'mark:new' }), /full/)
  const updated = recordMark(marks, { id: 'mark:7', name: 'New' })
  assert.equal(updated.length, MAX_FIELD_MARKS)
  assert.equal(updated.find(({ id }) => id === 'mark:7').name, 'New')
})

test('visits hold each region once, newest last, and staying changes nothing', async () => {
  const { field, ground } = await zone()
  const [centre, east] = [field.visit(ground([0, 5])), field.visit(ground([60, 5]))]
  assert.notEqual(centre.regionId, east.regionId)
  assert.equal(field.visit(ground([10, -10])).regionId, centre.regionId)
  let visits = recordRegionVisit([], centre)
  assert.equal(recordRegionVisit(visits, field.visit(ground([10, -10]))), visits)
  visits = [east, centre].reduce(recordRegionVisit, visits)
  assert.deepEqual(visits.map(({ regionId }) => regionId), [east.regionId, centre.regionId])
  const many = Array.from({ length: MAX_VISITS + 5 }, (_, index) => ({ regionId: 'region:' + index })).reduce(recordRegionVisit, [])
  assert.deepEqual([many.length, many[0].regionId], [MAX_VISITS, 'region:5'])
})

test('guidance gives distance and direction up to 384 m', async () => {
  const { field, ground, source } = await zone()
  const { distanceM, direction } = field.guidance(ground([0, 0]), ground([30, -40]))
  assert.ok(Math.abs(distanceM - 50) < .001)
  assert.deepEqual(direction.map(value => value.toFixed(3)), ['0.600', '-0.800'])
  assert.deepEqual(field.guidance(ground([0, 0]), ground([0, 0])).direction, [0, 0])
  // On other ground the direction follows the axes in which people walk there.
  const site = source.terrain.groundM([.6, .64, -.48]), chart = openCharts(source.terrain.radiusM).chartAt(site)
  const from = { ...ground([0, 0]), position: site }, to = { ...from, position: site.map((value, axis) => value + 30 * chart.right[axis] - 40 * chart.down[axis]) }
  assert.deepEqual(field.guidance(from, to).direction.map(value => value.toFixed(3)), ['0.600', '-0.800'])
  // Beyond the flat ground the terrain rises, so these points lie on the bare sphere.
  const pole = ground([0, 0]), radius = pole.position[1]
  const along = x => ({ ...pole, position: [x, Math.sqrt(radius ** 2 - x ** 2), 0] })
  assert.ok(field.guidance(pole, along(383.9)))
  assert.equal(field.guidance(pole, along(384.1)), null)
})
