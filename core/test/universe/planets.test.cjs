const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { aliasKey, checkRecord } = require('../../dist/universe/records')
const { MalformedSource, readCsv } = require('../../dist/universe/imports/csv')
const { exoplanetAdapter, reference } = require('../../dist/universe/imports/exoplanets')
const { gaiaRecords } = require('../../dist/universe/imports/gaia')
const { horizonsAdapter } = require('../../dist/universe/imports/horizons')
const { layerContent } = require('../../dist/universe/store')

const fixture = name => readFileSync(join(__dirname, 'fixtures', name), 'utf8')
const near = (actual, expected, part) => assert.ok(Math.abs(actual / expected - 1) < part, `${actual} is not ${expected}`)
const stars = new Map(gaiaRecords(readCsv(fixture('gaia-dr3.csv'), []).rows).records.flatMap(record => record.aliases.map(alias => [aliasKey(alias), record])))
const ps = fixture('exoplanets-ps.csv'), rows = readCsv(ps, []).rows, head = Object.keys(rows[0])
const csv = list => [head, ...list.map(row => head.map(name => row[name]))].map(line => line.map(value => `"${value.replaceAll('"', '""')}"`).join(',')).join('\n')
const planets = list => exoplanetAdapter.assemble([{ cursor: 'count', text: 'n\n1' }, { cursor: 'all', text: typeof list === 'string' ? list : csv(list) }], {}, async () => stars)
const row = name => rows.find(({ pl_name: planet }) => planet === name)

test('a planet belongs to the star that Gaia names, with the values of one paper', async () => {
  const { records, issues, references } = await planets(ps)
  for (const record of records) checkRecord(record)
  assert.deepEqual(records.map(({ name }) => name), ['Barnard b', 'Barnard c', 'Barnard d', 'Barnard e', 'Proxima Cen b', 'Proxima Cen d'])
  assert.deepEqual(issues.map(({ outcome, reason }) => outcome + ' ' + reason).sort(), ['unplaced host_not_in_catalog', 'unplaced host_not_in_catalog', 'unplaced host_not_in_catalog', 'unplaced host_without_gaia_name'])
  const barnard = stars.get(aliasKey({ source: 'gaia', release: 'dr3', id: '4472832130942575872' })), planet = records[0], { orbitalPeriodS, minimumMassKg, massKg, hostMassKg } = planet.quantities
  assert.deepEqual([planet.systemId, planet.parentId], [barnard.systemId, barnard.id])
  near(orbitalPeriodS.value, 3.1542 * 86_400, 1e-12)
  near(minimumMassKg.value, 0.00094076 * 1.898125e27, 1e-4)
  near(hostMassKg.value, 0.162 * 1.98841e30, 1e-4)
  // A minimum mass is no mass, and a transit that nobody saw gives no size.
  assert.deepEqual([massKg, planet.quantities.radiusM, minimumMassKg.basis, orbitalPeriodS.basis], [undefined, undefined, 'inferred', 'observed'])
  assert.deepEqual(new Set(references.map(({ id }) => id)), new Set(records.flatMap(({ quantities }) => Object.values(quantities).map(({ from }) => from))))
  assert.match(reference(row('Proxima Cen b').pl_refname).attribution, /^Suárez Mascareño et al\. 2025, https:\/\/ui\.adsabs/)
  assert.match(reference(row('Proxima Cen b').pl_refname).id, /^nasa-ps\.suarez-mascareno-et-al-2025\.[0-9a-f]{8}$/)
  const layer = list => layerContent({ id: 'x', kind: 'observed', models: [], records: list, sources: references.map(source => ({ ...source, release: 'ps', query: null, artifacts: [], retrievedAt: null, use: 'unreviewed' })) }).digest
  assert.equal(layer(records), layer((await planets([...rows].reverse())).records))
})

test('planets with impossible values or an unclear host are set aside (synthetic rows)', async () => {
  const only = async (changes, more = []) => { const { records, issues } = await planets([{ ...row('Barnard b'), ...changes }, ...more]); return records.length ? records[0] : issues[0].reason }
  for (const [changes, reason] of [[{ pl_orbeccen: '1' }, 'invalid_value:eccentricity'], [{ pl_orbper: '0' }, 'invalid_value:orbitalPeriodS'], [{ pl_orbsmax: '-1' }, 'invalid_value:semiMajorAxisM'], [{ pl_orbincl: '181' }, 'invalid_value:inclinationRad'],
    [{ pl_orbper: 'x' }, 'not_a_number'], [{ pl_orbpererr1: '-1' }, 'invalid_error:orbitalPeriodS'], [{ pl_orbperlim: '5' }, 'invalid_limit:orbitalPeriodS'], [{ pl_refname: '' }, 'no_reference'], [{ gaia_dr3_id: 'Gaia DR2 5' }, 'invalid_host_name']]) {
    assert.equal(await only(changes), reason)
  }
  const unknown = await only({ pl_orbper: '', pl_orbeccen: '', pl_orbsmaxerr1: '0', pl_orbsmaxerr2: '0', pl_msinijlim: '1' })
  assert.deepEqual([unknown.quantities.orbitalPeriodS, unknown.quantities.eccentricity, unknown.quantities.semiMajorAxisM.interval, unknown.quantities.minimumMassKg.limit], [undefined, undefined, null, 'upper'])
  const other = { ...row('Barnard c') }
  // One host with two Gaia names, two hosts with one, and two solutions for one planet.
  assert.equal(await only({}, [{ ...other, gaia_dr3_id: 'Gaia DR3 5853498713190525696' }]), 'ambiguous_host')
  assert.equal(await only({}, [{ ...other, hostname: 'Somebody' }]), 'ambiguous_host')
  assert.equal(await only({}, [{ ...row('Barnard b'), st_mass: '0.2' }]), 'conflicting_rows')
  assert.equal((await planets([row('Barnard b'), row('Barnard b')])).records.length, 1)
  // Two papers about one star stay apart.
  const { records } = await planets([row('Barnard b'), { ...other, st_mass: '0.2', pl_refname: 'Somebody 2026' }])
  assert.deepEqual(records.map(({ quantities }) => Math.round(quantities.hostMassKg.value / 1.98841e28)), [16, 20])
  assert.notEqual(records[0].quantities.hostMassKg.from, records[1].quantities.hostMassKg.from)
  assert.equal(exoplanetAdapter.read('COUNT(*)\n12\n', 'count').expected, 12)
  assert.throws(() => exoplanetAdapter.read(csv([{ ...row('Barnard b'), default_flag: '0' }]), 'all'), MalformedSource)
  for (const bad of [{}, { maximumDistancePc: 5000 }, { maximumDistancePc: 10, x: 1 }]) assert.throws(() => exoplanetAdapter.check(bad))
})

const bodies = ['10', '399', '301', '599', '501', '999', '901'], time = horizonsAdapter.check({ start: '2000-01-01', stop: '2000-01-02', bodies, stepHours: 12 })
const answers = Object.fromEntries(bodies.map(code => [code, fixture(`horizons/${code}.json`)]))
const solar = (changes = {}) => horizonsAdapter.assemble(bodies.map((code, index) => ({ cursor: String(index), text: changes[code] ?? answers[code] })), time)

test('the Solar System has exact samples, valid only for their time', async () => {
  const { records, issues, ephemerides, documents } = await solar()
  for (const record of records) checkRecord(record)
  assert.deepEqual([records.length, issues.length, ephemerides.length], [8, 0, 7])
  const byName = Object.fromEntries(records.map(record => [record.name, record])), at = name => JSON.parse(documents[ephemerides.findIndex(({ body }) => body === byName[name].id)])
  assert.equal(byName.Moon.parentId, byName.Earth.id)
  near(byName.Earth.quantities.massKg.value, 5.9722e24, 1e-4)
  assert.deepEqual(byName.Earth.quantities.radiusM, { value: 6371010, basis: 'observed', from: 'jpl-horizons', interval: [6370990, 6371030] })
  for (const [name, mass, radius] of [['Sun', 1.98841e30, 6.957e8], ['Moon', 7.346e22, 1.73753e6], ['Jupiter', 1.89812e27, 6.9911e7], ['Io', 8.9297e22, 1.82149e6], ['Pluto', 1.3025e22, 1.1883e6], ['Charon', 1.5897e21, 606e3]]) {
    near(byName[name].quantities.massKg.value, mass, 1e-3); near(byName[name].quantities.radiusM.value, radius, 1e-9)
  }
  const earth = at('Earth'), moon = at('Moon')
  assert.deepEqual([earth.model, earth.startJd, earth.stepS, earth.states.length], ['DE441', 2_451_544.5, 43_200, 3])
  assert.deepEqual(earth.states[0].slice(0, 2), [-2.627903751048988e10, 1.325734811684155e11])
  assert.ok(Math.abs(Math.hypot(...[0, 1, 2].map(axis => earth.states[1][axis] - moon.states[1][axis])) - 4.03e8) < 3e6)
  assert.deepEqual([ephemerides[0].fromJd, ephemerides[0].toJd], [2_451_544.5, 2_451_545.5])
})

test('a body without an ephemeris is left out, and a wrong answer is refused (synthetic answers)', async () => {
  const missing = JSON.stringify({ error: 'No ephemeris for target "Earth" after A.D. 2650' }), { records, issues } = await solar({ 399: missing })
  assert.deepEqual(issues.map(({ id, reason }) => [id, reason]), [['salimon-real:sol.b399', 'no_ephemeris_for_this_time'], ['salimon-real:sol.b301', 'parent_without_ephemeris']])
  assert.ok(!records.some(({ name }) => name === 'Earth' || name === 'Moon'))
  const read = (text, more = {}) => horizonsAdapter.read(text, '1', { ...time, ...more })
  assert.deepEqual(read(answers[399]), { rows: 3, next: '2' })
  for (const text of ['<html>', '{}', JSON.stringify({ error: 'bad input' }), answers[301], answers[399].replace('KM-S', 'AU-D'), answers[399].replace(/Reference frame : ICRF/, 'Reference frame : Ecliptic'),
    answers[399].replace('Solar System Barycenter (0)', 'Sun (10)'), answers[399].replace('2451545.000000000', '2451545.100000000'), answers[399].replace('$$EOE', ''), answers[399].replace(/2451545\.5[\s\S]*?\$\$EOE/, '$$$$EOE'),
    answers[399].replaceAll(' TDB', ' UT ')]) assert.throws(() => read(text), MalformedSource, text.slice(0, 40))
  assert.throws(() => read(answers[399], { stop: '2000-01-03' }), MalformedSource)
  for (const bad of [{ start: '2000-01-01', stop: '2000-01-01' }, { start: '2000-02-30', stop: '2001-01-01' }, { start: '2000-01-01', stop: '2009-01-01' }, { start: '2000-01-01', stop: '2000-02-01', bodies: ['399'] },
    { start: '2000-01-01', stop: '2000-02-01', bodies: ['10', '301'] }, { start: '2000-01-01', stop: '2000-02-01', bodies: ['10', "399';x"] }]) assert.throws(() => horizonsAdapter.check(bad), JSON.stringify(bad))
  assert.equal(horizonsAdapter.check({ start: '2027-01-01', stop: '2028-01-01' }).bodies.length, 21)
})
