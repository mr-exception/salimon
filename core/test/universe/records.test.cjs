const assert = require('node:assert/strict')
const { test } = require('node:test')
const { awakeningRecords } = require('../../dist/universe/awakening')
const { baselineLayer } = require('../../dist/universe/baseline')
const { canonicalDigest, canonicalJson } = require('../../dist/universe/canonical')
const { CELL_M, LIGHT_YEAR_M, SECTOR_M, SUN, distanceBetween, galacticPosition, offsetBetween, sectorKey, sectorOf, sectorsAround, translated } = require('../../dist/universe/coordinates')
const { checkRecord, recordDigest } = require('../../dist/universe/records')
const { layerContent } = require('../../dist/universe/store')
const { approvedWorlds } = require('../../dist/world/catalog')
const { openWorldRegistry } = require('../../dist/world/registry')
const { fixtureWorlds } = require('../world/fixture-worlds.cjs')

test('equal values have one text and one digest, and a value without a canonical form has none', () => {
  assert.equal(canonicalJson({ b: [1, null], a: { d: 'é', c: 0.1 } }), '{"a":{"c":0.1,"d":"é"},"b":[1,null]}')
  assert.equal(canonicalDigest('record', { a: 1, b: 2 }), canonicalDigest('record', { b: 2, a: 1 }))
  assert.notEqual(canonicalDigest('record', { a: 1 }), canonicalDigest('layer', { a: 1 }))
  for (const value of [NaN, Infinity, -0, undefined, 1n, new Date(0), { a: undefined }, [,]]) assert.throws(() => canonicalJson(value), /canonical/)
})

test('a place keeps a tenth of a millimetre across the whole galaxy', () => {
  const far = galacticPosition([-900_000_000, 5, 7], [CELL_M / 2, -CELL_M / 2 - 0.5, 0.125])
  assert.deepEqual(far, { cell: [-899_999_999, 4, 7], offsetM: [-CELL_M / 2, CELL_M / 2 - 0.5, 0.125] })
  assert.deepEqual(translated(translated(far, [1e17, -1e17, 3]), [-1e17, 1e17, -3]), far)
  assert.deepEqual(offsetBetween(translated(SUN, [0.25, 0, -4]), SUN), [0.25, 0, -4])
  assert.throws(() => galacticPosition([1_000_000_001, 0, 0], [0, 0, 0]), /outside/)
  assert.throws(() => galacticPosition([0, 0, 0], [NaN, 0, 0]), /outside/)
})

test('sectors around a place are complete at their borders and bounded', () => {
  const center = galacticPosition([-1, -1, 0], [0, 0, 0]), radius = 12 * LIGHT_YEAR_M, keys = new Set(sectorsAround(center, radius).map(sectorKey))
  assert.equal(sectorKey(sectorOf(center)), '-1_-1_0')
  for (let index = 0; index < 4000; index++) {
    const turn = index * 2.399963, up = 1 - 2 * (index + 0.5) / 4000, flat = Math.sqrt(1 - up * up), r = radius * (index % 7 + 1) / 7
    assert.ok(keys.has(sectorKey(sectorOf(translated(center, [r * flat * Math.cos(turn), r * flat * Math.sin(turn), r * up])))))
  }
  assert.ok(keys.size < (2 * Math.ceil(radius / SECTOR_M) + 1) ** 3)
  assert.throws(() => sectorsAround(center, 1e20), /too many/)
})

test('the published cohort keeps its bodies, values, places and documents', async () => {
  const { worlds } = await openWorldRegistry(approvedWorlds), records = awakeningRecords(worlds), byId = new Map(records.map(record => [record.id, record]))
  assert.equal(records.length, 77)
  const count = kind => records.filter(record => record.kind === kind).length
  // The archived publication holds eight systems and 26 planets.
  assert.deepEqual(['system', 'star', 'planet', 'minor', 'station'].map(count), [8, 8, 26, 8, 1])
  const away = id => distanceBetween(byId.get(id).state.position, SUN) / LIGHT_YEAR_M
  // The distance from the archived design, and the ones that the bundled worlds state.
  assert.deepEqual(['s000000', 's000006', 's000007'].map(key => away('salimon-fiction:awakening.' + key)), [37.55006266702156, 40.910324388673345, 41.382524640858236])
  const vesper = byId.get('salimon-fiction:awakening.s000000.p00')
  assert.deepEqual([vesper.quantities.massKg.value, vesper.quantities.radiusM.value, vesper.quantities.orbitalPeriodS.value], [5.639346998907795e23, 2985359, 13834173.738447988])
  for (const { bundle, seeds, world } of worlds) {
    const planet = byId.get(bundle.bodyId)
    assert.deepEqual(planet.documents.map(({ digest }) => digest), [bundle.world.digest, bundle.motion.digest, bundle.environment.digest])
    assert.deepEqual([planet.seeds.terrain, planet.seeds.resources], [String(seeds.terrain), String(seeds.resources)])
    const [nearest, farthest] = world.starter.earthDistanceLy
    assert.ok(away(planet.systemId) >= nearest && away(planet.systemId) <= farthest)
  }
  assert.ok(records.every(({ basis }) => basis !== 'observed'))
})

test('a world that is not the one of the catalog is refused', async t => {
  const { root, registry } = fixtureWorlds(t), { worlds } = await openWorldRegistry(registry, root)
  assert.equal(awakeningRecords(worlds).filter(({ kind }) => kind === 'station').length, 2)
  const [first, second] = worlds
  assert.throws(() => awakeningRecords([first, { ...second, motion: { ...second.motion, planet_mass_kg: 1e24 } }]), /not the one of the catalog/)
  assert.throws(() => awakeningRecords([first, { ...second, seeds: { ...second.seeds, terrain: 1n } }]), /not the one of the catalog/)
  assert.throws(() => awakeningRecords([first, { ...second, bundle: { ...second.bundle, bodyId: 'salimon-fiction:awakening.s000099.p00' } }]), /not part of the catalog/)
})

test('a layer has the same digest in any order, and another one after any change', async () => {
  const input = await baselineLayer(), { digest, manifest } = layerContent(input)
  assert.equal(digest, '7f000caf9ad4c71d734497275325740c61be27b0fb8371f01cd6f680e8ef7db3')
  assert.equal(layerContent({ ...input, records: [...input.records].reverse() }).digest, digest)
  assert.equal(manifest.records, 77)
  const [first, ...rest] = input.records
  assert.notEqual(layerContent({ ...input, records: [{ ...first, name: 'Nacre Reach' }, ...rest] }).digest, digest)
  assert.throws(() => layerContent({ ...input, records: [first, ...input.records] }), /Repeated/)
  assert.throws(() => layerContent({ ...input, records: [] }), /empty/)
})

test('a record that could not be trusted, told apart or traced back is refused', async () => {
  const { records } = await baselineLayer(), system = records.find(({ kind }) => kind === 'system'), planet = records.find(({ orbit }) => orbit), mass = planet.quantities.massKg
  const real = { ...system, id: 'salimon-real:barnard', systemId: 'salimon-real:barnard', basis: 'observed', aliases: [{ source: 'gaia', release: 'dr3', id: '4472832130942575872' }] }
  for (const record of [system, planet, real]) assert.equal(checkRecord(record), record)
  assert.equal(recordDigest(planet), recordDigest(JSON.parse(JSON.stringify(planet))))
  const refused = (record, reason) => assert.throws(() => checkRecord(record), reason)
  refused({ ...planet, extra: 1 }, /fields/)
  refused({ ...planet, schema: 2 }, /identity/)
  refused({ ...planet, id: '4472832130942575872' }, /identity/)
  refused({ ...planet, parentId: planet.id }, /place/)
  refused({ ...planet, parentId: null }, /place/)
  refused({ ...planet, state: system.state }, /place/)
  refused({ ...system, state: null }, /place/)
  refused({ ...planet, basis: 'observed' }, /basis/)
  refused({ ...planet, aliases: real.aliases }, /basis/)
  refused({ ...real, aliases: [] }, /basis/)
  refused({ ...real, aliases: [...real.aliases, ...real.aliases] }, /aliases/)
  const quantities = change => ({ ...planet, quantities: { ...planet.quantities, ...change } })
  refused(quantities({ massKg: { ...mass, value: 0 } }), /value of massKg/)
  refused(quantities({ massKg: { ...mass, value: NaN } }), /value of massKg/)
  refused(quantities({ massKg: { ...mass, interval: [mass.value * 2, mass.value * 3] } }), /interval/)
  refused(quantities({ massKg: { ...mass, basis: 'measured' } }), /origin/)
  refused(quantities({ weight: mass }), /unknown quantity/)
  refused(quantities({ eccentricity: { ...mass, value: 1 } }), /eccentricity/)
  refused({ ...planet, orbit: { ...planet.orbit, eccentricity: 1 } }, /orbit values/)
  refused({ ...planet, orbit: { ...planet.orbit, axes: [[1, 0, 0], [1, 0, 0]] } }, /orbit axes/)
  refused({ ...planet, orbit: { ...planet.orbit, epoch: { ...planet.orbit.epoch, scale: 'utc' } } }, /orbit/)
  refused({ ...system, state: { ...system.state, position: { cell: [0.5, 0, 0], offsetM: [0, 0, 0] } } }, /state/)
  refused({ ...planet, seeds: { terrain: '18446744073709551616' } }, /seeds/)
  refused({ ...planet, seeds: { terrain: '1', visual: '1' } }, /seeds/)
  refused({ ...planet, documents: [{ kind: 'world', revision: 'x', digest: 'y' }] }, /documents/)
  const input = await baselineLayer()
  const unsourced = { ...real, state: { ...real.state, basis: 'observed', from: 'gaia' } }
  assert.throws(() => layerContent({ ...input, records: [unsourced] }), /without a source/)
  const twin = { ...real, id: 'salimon-real:other', systemId: 'salimon-real:other' }
  assert.throws(() => layerContent({ ...input, records: [real, twin] }), /share the alias/)
})
