const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { MAS_RAD, YEAR_S, epochOfJulianDay, galactocentric, julianDayTtFromTcb, placeStar, secondsBetween } = require('../../dist/universe/astrometry')
const { PARSEC_M, SUN, offsetBetween } = require('../../dist/universe/coordinates')
const { REFERENCE_EPOCH, checkRecord } = require('../../dist/universe/records')
const { MalformedSource, optionalNumber, readCsv } = require('../../dist/universe/imports/csv')
const { gaiaAdapter, gaiaRecords, gaiaStar, realSystemId } = require('../../dist/universe/imports/gaia')
const { layerContent } = require('../../dist/universe/store')

// Real rows of Gaia DR3. See fixtures/README.md.
const real = readCsv(readFileSync(join(__dirname, 'fixtures/gaia-dr3.csv'), 'utf8'), ['source_id']).rows
const barnard = real.find(({ source_id }) => source_id === '4472832130942575872'), proxima = real.find(({ source_id }) => source_id === '5853498713190525696')
const near = (actual, expected, error, what) => assert.ok(Math.abs(actual - expected) <= error, `${what ?? 'value'} ${actual} is not ${expected} within ${error}`)
const layer = ({ records }) => layerContent({ id: 'x', kind: 'observed', models: gaiaAdapter.models, records, sources: [{ ...gaiaAdapter.source, query: 'q', artifacts: [], retrievedAt: null }] })

test('galactic directions, epochs and motions agree with published values', () => {
  // Galactic longitude and latitude as SIMBAD gives them for J2000, so the rows of J2016 go back 16 years.
  for (const [row, longitude, latitude, parsec] of [[barnard, 31.0087, 14.0626, 1.8282], [proxima, 313.9399, -1.9271, 1.3020]]) {
    const star = placeStar({ raDeg: Number(row.ra) - 16 * row.pmra / 3.6e6 / Math.cos(row.dec * Math.PI / 180), decDeg: row.dec - 16 * row.pmdec / 3.6e6, distanceM: 1000 / Number(row.parallax) * PARSEC_M, pmRaMasPerYr: 0, pmDecMasPerYr: 0, radialVelocityMps: 0, epoch: REFERENCE_EPOCH })
    const [x, y, z] = offsetBetween(star.position, SUN), distance = Math.hypot(x, y, z)
    near(distance / PARSEC_M, parsec, 1e-3, 'distance')
    near((Math.atan2(-y, -x) * 180 / Math.PI + 360) % 360, longitude, 0.01, 'longitude')
    near(Math.asin(z / distance) * 180 / Math.PI, latitude, 0.01, 'latitude')
  }
  near(Math.hypot(...galactocentric([0.6, 0, 0.8])), 1, 1e-12)
  // 2000-01-01 12:00 TT, and the 2016.0 of Gaia, where TCB is about 19 s ahead.
  assert.deepEqual(epochOfJulianDay(2_451_545), { day: 10957, nanos: 43_200_000_000_000, scale: 'tt' })
  near((2_457_389 - julianDayTtFromTcb(2_457_389)) * 86_400, 19.1, 0.1, 'TCB')
  near(secondsBetween(REFERENCE_EPOCH, epochOfJulianDay(2_457_389)) / YEAR_S, 10, 0.01)
})

test('a star moves from the epoch of its observation to that of the catalog', () => {
  const { system, star } = gaiaStar(barnard), from = offsetBetween(system.state.position, SUN), distance = Number(star.quantities.distanceM.value)
  const then = offsetBetween(placeStar({ raDeg: Number(barnard.ra), decDeg: Number(barnard.dec), distanceM: distance, pmRaMasPerYr: null, pmDecMasPerYr: null, radialVelocityMps: null, epoch: REFERENCE_EPOCH }).position, SUN)
  const moved = from.map((value, axis) => value - then[axis]), way = moved.map(value => value / (10 * YEAR_S) / 1000)
  // Heliocentric U, V, W of Barnard's Star in km/s, here with the first two axes turned around.
  near(-way[0], -141, 2, 'U'); near(-way[1], 4.6, 2, 'V'); near(way[2], 18.6, 2, 'W')
  const expected = Math.hypot(Number(barnard.pmra), Number(barnard.pmdec)) * MAS_RAD * 10 * distance
  near(Math.hypot(...moved), Math.hypot(expected, 110_468.22 * 10 * YEAR_S), 0.001 * expected)
  assert.equal(system.state.velocityMps.length, 3)
  assert.deepEqual(system.state.epoch, REFERENCE_EPOCH)
  assert.deepEqual(star.quantities.parallaxMas, { value: 546.975939730948, basis: 'observed', from: 'gaia-dr3', interval: [546.975939730948 - 0.040116355, 546.975939730948 + 0.040116355] })
  assert.equal(star.quantities.distanceM.basis, 'inferred')
  assert.equal(star.quantities.massKg, undefined)
})

test('real rows give places only where their parallax allows one', () => {
  const { records, issues } = gaiaRecords(real), reasons = Object.groupBy(issues, ({ reason }) => reason)
  for (const record of records) checkRecord(record)
  assert.equal(records.length / 2 + issues.length, real.length)
  assert.deepEqual(Object.fromEntries(Object.entries(reasons).map(([reason, list]) => [reason, list.length]).sort()), { no_parallax: 2, parallax_not_positive: 2, parallax_uncertain: 2, poor_astrometry: 1 })
  assert.ok(issues.every(({ outcome }) => outcome === 'unplaced'))
  const without = real.filter(row => row.radial_velocity === '').map(row => gaiaStar(row)).filter(found => found.system)
  assert.ok(without.length >= 3 && without.every(({ system, star }) => system.state.velocityMps === null && star.quantities.radialVelocityMps === undefined))
  // Names are text. As a number this one would lose its last digits.
  assert.ok(records.some(({ aliases: [alias] }) => alias.id === '5853498713190525696' && alias.source === 'gaia' && alias.release === 'dr3'))
  assert.equal(layer({ records }).digest, layer(gaiaRecords([...real].reverse())).digest)
})

test('broken rows are set aside with their reason (synthetic rows)', () => {
  const outcome = change => { const found = gaiaStar({ ...barnard, ...change }); return found.outcome ? [found.outcome, found.reason] : 'placed' }
  for (const [change, ...expected] of [[{ parallax: '-3' }, 'unplaced', 'parallax_not_positive'], [{ parallax: '0' }, 'unplaced', 'parallax_not_positive'], [{ parallax: '' }, 'unplaced', 'no_parallax'],
    [{ parallax_error: '0' }, 'unplaced', 'parallax_uncertain'], [{ parallax_error: '60' }, 'unplaced', 'parallax_uncertain'], [{ ruwe: '1.5' }, 'unplaced', 'poor_astrometry'], [{ ruwe: '' }, 'unplaced', 'poor_astrometry'],
    [{ parallax: 'NaN' }, 'quarantined', 'not_a_number'], [{ dec: '91' }, 'quarantined', 'invalid_direction'], [{ ra: '360' }, 'quarantined', 'invalid_direction'], [{ ref_epoch: '2015.5' }, 'quarantined', 'invalid_direction'],
    [{ duplicated_source: 'True' }, 'quarantined', 'duplicated_source'], [{ duplicated_source: '?' }, 'quarantined', 'invalid_flag'], [{ pmra: '' }, 'quarantined', 'incomplete_motion'], [{ ra_error: '-1' }, 'quarantined', 'negative_error']]) {
    assert.deepEqual(outcome(change), expected, JSON.stringify(change))
  }
  const still = gaiaStar({ ...barnard, pmra: '', pmra_error: '', pmdec: '', pmdec_error: '' })
  assert.equal(still.system.state.velocityMps, null)
  assert.equal(still.star.quantities.properMotionRaMasPerYr, undefined)
  // The same row twice is one star. Two different rows with one name are nobody.
  assert.equal(gaiaRecords([barnard, barnard]).records.length, 2)
  const both = gaiaRecords([barnard, { ...barnard, parallax: '500' }, barnard])
  assert.deepEqual([both.records, both.issues], [[], [{ id: barnard.source_id, outcome: 'quarantined', reason: 'conflicting_rows' }]])
  assert.match(realSystemId({ source: 'gaia', release: 'dr3', id: '1' }), /^salimon-real:s[0-9a-f]{20}$/)
  assert.notEqual(realSystemId({ source: 'gaia', release: 'dr3', id: '1' }), realSystemId({ source: 'gaia', release: 'dr4', id: '1' }))
})

test('source documents are read strictly', () => {
  assert.deepEqual(readCsv('a,b\r\n"x ""y"", z",\n1,2', ['a']).rows, [{ a: 'x "y", z', b: '' }, { a: '1', b: '2' }])
  for (const text of ['', 'a\n"x', 'a\n"x"y', 'a\nx"y', 'a,a\n1,2', 'b\n1', 'a,b\n1', '<VOTABLE>error</VOTABLE>']) assert.throws(() => readCsv(text, ['a']), MalformedSource, text)
  assert.deepEqual(['', ' ', 'null', '-1.5e3', '+.5', '-0'].map(optionalNumber), [null, null, null, -1500, 0.5, 0])
  for (const text of ['NaN', 'Infinity', '1,5', '0x10', '1e999']) assert.throws(() => optionalNumber(text), MalformedSource, text)
  const row = id => Object.values({ ...barnard, source_id: id }).join(','), head = Object.keys(barnard).join(',')
  assert.deepEqual(gaiaAdapter.read([head, row('7'), row('9')].join('\n'), '5'), { rows: 2, next: null })
  for (const ids of [['9', '7'], ['5'], ['7', '7'], ['x']]) assert.throws(() => gaiaAdapter.read([head, ...ids.map(row)].join('\n'), '5'), MalformedSource)
  assert.throws(() => gaiaAdapter.read('n\nmany\n', 'count'), MalformedSource)
  for (const bad of [{}, { minimumParallaxMas: 1 }, { minimumParallaxMas: '100' }, { minimumParallaxMas: 100, where: '1=1' }]) assert.throws(() => gaiaAdapter.check(bad))
})
