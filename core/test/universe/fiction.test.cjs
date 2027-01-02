const assert = require('node:assert/strict')
const { test } = require('node:test')
const { Worker } = require('node:worker_threads')
const { join } = require('node:path')
const { canonicalDigest } = require('../../dist/universe/canonical')
const { AU_M, LIGHT_YEAR_M, SECTOR_M, SUN, distanceBetween, sectorKey, sectorOf, sectorsAround, translated } = require('../../dist/universe/coordinates')
const { fictionDefinition, fictionRecipe, fictionalGalaxy } = require('../../dist/universe/fiction')
const { checkRecord, isBodyId, recordDigest } = require('../../dist/universe/records')
const { requireLifecyclePlanetId } = require('../../dist/characters/run-persistence')

const definition = fictionDefinition([]), galaxy = fictionalGalaxy(definition), center = translated(SUN, [55 * LIGHT_YEAR_M, 0, 0])
const sectors = sectorsAround(center, 20 * LIGHT_YEAR_M), slots = sectors.flatMap(sector => galaxy.systems(sector, [])), systems = slots.map(slot => galaxy.bodies(slot)), bodies = systems.flat()
const median = list => list.sort((a, b) => a - b)[list.length >> 1]

test('the recipe always gives the same bodies, in any order and in any thread', async () => {
  // Another value here means that published bodies changed. That needs another evaluator, never another number in this test.
  assert.equal(fictionRecipe(definition).digest, 'd87801b11500a200317f20a97604091b52afa3cc33cf4b101e01438dd12d59a2')
  assert.equal(canonicalDigest('layer', systems.slice(0, 5).map(list => list.map(recordDigest))), '51c222a23f9adaee1d1564611d7b67ce90bebaac4244892e26da379ce44a0dbe')
  const { systemId } = slots[3]
  assert.deepEqual(fictionalGalaxy(structuredClone(definition)).bodies(galaxy.places(galaxy.locate(systemId).sector).find(slot => slot.systemId === systemId)), systems[3])
  const script = `const { parentPort, workerData } = require('node:worker_threads'); const { fictionalGalaxy } = require(workerData.path); const { recordDigest } = require(workerData.records)
    const galaxy = fictionalGalaxy(workerData.definition); parentPort.postMessage(workerData.sectors.reverse().flatMap(sector => galaxy.systems(sector, []).reverse().flatMap(slot => galaxy.bodies(slot).map(recordDigest))).sort())`
  const answers = await Promise.all([0, 1].map(() => new Promise((resolve, reject) => new Worker(script, { eval: true, workerData: { definition, sectors: sectors.slice(0, 12), path: join(__dirname, '../../dist/universe/fiction'), records: join(__dirname, '../../dist/universe/records') } }).once('message', resolve).once('error', reject))))
  const here = sectors.slice(0, 12).flatMap(sector => galaxy.systems(sector, []).flatMap(slot => galaxy.bodies(slot).map(recordDigest))).sort()
  for (const answer of answers) assert.deepEqual(answer, here)
  // Another seed is another galaxy.
  assert.notDeepEqual(fictionalGalaxy({ ...definition, seed: '1' }).places([3509, 1, 0]), galaxy.places([3509, 1, 0]))
})

test('every body is a valid record with a name of its own', () => {
  for (const record of bodies) checkRecord(record)
  assert.equal(new Set(bodies.map(({ id }) => id)).size, bodies.length)
  assert.equal(new Set(bodies.flatMap(({ seeds }) => Object.values(seeds))).size, bodies.reduce((sum, { seeds }) => sum + Object.keys(seeds).length, 0))
  for (const { id, basis, aliases, kind, quantities, orbit, state } of bodies) {
    if (kind !== 'system') requireLifecyclePlanetId(id)
    assert.ok(isBodyId(id) && basis === 'fictional' && !aliases.length)
    assert.ok([state, orbit, ...Object.values(quantities)].every(value => !value || value.basis === 'fictional'))
  }
  for (const [index, { systemId, position }] of slots.entries()) {
    assert.equal(sectorKey(sectorOf(position)), sectorKey(galaxy.locate(systemId).sector))
    assert.equal(systems[index][0].id, systemId)
  }
  for (const id of ['salimon-fiction:awakening.s000007.p00', 'salimon-fiction:mw1.03509_0_0.s0001', 'salimon-fiction:mw1.-0_0_0.s0001', 'salimon-fiction:mw1.1_2.s0001', 'salimon-fiction:mw1.1_2_3.s1', 'salimon-real:mw1.1_2_3.s0001']) assert.equal(galaxy.locate(id), null)
  assert.throws(() => fictionalGalaxy({ ...definition, namespace: 'awakening' }))
})

test('systems are physically plausible', () => {
  const G = 6.6743e-11
  for (const records of systems) {
    const byId = new Map(records.map(record => [record.id, record])), planets = records.filter(({ kind }) => kind === 'planet'), stars = records.filter(({ kind }) => kind === 'star')
    for (const { id, kind, parentId, orbit, quantities } of records) {
      if (!orbit) continue
      const parent = byId.get(parentId), { semiMajorAxisM: a, eccentricity: e, periodS } = orbit, massKg = quantities.massKg.value
      // Kepler's third law. Two stars share the way around their centre.
      const around = kind === 'star' ? stars.reduce((sum, star) => sum + star.quantities.massKg.value, 0) : parent.quantities.massKg.value + massKg, axis = kind === 'star' ? stars.reduce((sum, star) => sum + star.orbit.semiMajorAxisM, 0) : a
      assert.ok(Math.abs((2 * Math.PI / periodS) ** 2 * axis ** 3 / (G * around) - 1) < 1e-6, id)
      const density = massKg / (4 / 3 * Math.PI * quantities.radiusM.value ** 3)
      if (kind !== 'star') assert.ok(density > 150 && density < 14_000, `${id} ${density}`)
      if (kind === 'moon') {
        const hill = parent.orbit.semiMajorAxisM * (1 - parent.orbit.eccentricity) * Math.cbrt(parent.quantities.massKg.value / (3 * byId.get(parent.parentId).quantities.massKg.value))
        assert.ok(a * (1 + e) < 0.35 * hill && a * (1 - e) > 3 * parent.quantities.radiusM.value && massKg < 0.01 * parent.quantities.massKg.value, id)
      }
    }
    for (let index = 1; index < planets.length; index++) {
      const [inner, outer] = [planets[index - 1], planets[index]], hill = Math.cbrt((inner.quantities.massKg.value + outer.quantities.massKg.value) / (3 * byId.get(inner.parentId).quantities.massKg.value))
      assert.ok(outer.orbit.semiMajorAxisM * (1 - outer.orbit.eccentricity) - inner.orbit.semiMajorAxisM * (1 + inner.orbit.eccentricity) > 2 * hill * inner.orbit.semiMajorAxisM, outer.id)
    }
    // No small body crosses the way of a planet.
    for (const { id, orbit: small } of records.filter(({ kind }) => kind === 'minor')) for (const { orbit } of planets) {
      const inside = small.semiMajorAxisM * (1 + small.eccentricity) < orbit.semiMajorAxisM * (1 - orbit.eccentricity), outside = small.semiMajorAxisM * (1 - small.eccentricity) > orbit.semiMajorAxisM * (1 + orbit.eccentricity)
      assert.ok(inside || outside, id)
    }
  }
})

test('numbers of stars, masses and bodies are those of the published model', () => {
  const volume = 4 / 3 * Math.PI * (20 / 3.2616) ** 3, inside = slots.filter(({ position }) => distanceBetween(position, center) < 20 * LIGHT_YEAR_M).length
  // About 0.12 systems in a cubic parsec near the Sun.
  assert.ok(inside / volume > 0.07 && inside / volume < 0.18, String(inside / volume))
  const masses = bodies.filter(({ id }) => id.endsWith('.a')).map(({ quantities }) => quantities.massKg.value / 1.98841e30), sizes = systems.map(({ length }) => length)
  assert.ok(median(masses) > 0.15 && median(masses) < 0.35 && Math.min(...masses) >= 0.0799 && Math.max(...masses) < 8)
  assert.ok(median(sizes) > 25 && median(sizes) < 70 && Math.max(...sizes) < 200)
  // Denser towards the centre, and empty far outside, above the disc and around Earth.
  const count = (x, y, z) => [0, 1, 2, 3].reduce((sum, step) => sum + galaxy.places([x + step, y, z]).length, 0)
  assert.ok(count(0, 0, 0) > 1000 && count(0, 0, 0) < 30_000 && count(1000, 0, 0) > 4 * count(3509, 0, 0) / 2)
  assert.equal(count(3509, 0, 2000) + count(15_000, 0, 0), 0)
  const around = sectorsAround(SUN, 25 * LIGHT_YEAR_M)
  assert.ok(around.flatMap(sector => galaxy.places(sector)).length > 50)
  assert.equal(around.flatMap(sector => galaxy.systems(sector, [])).filter(({ position }) => distanceBetween(position, SUN) < 30 * LIGHT_YEAR_M).length, 0)
  assert.ok(SECTOR_M > 7 * LIGHT_YEAR_M && AU_M > 0)
})

test('a known system takes the place of a fictional one', () => {
  const [{ position, systemId }] = slots, { sector } = galaxy.locate(systemId), before = galaxy.systems(sector, [])
  const after = galaxy.systems(sector, [translated(position, [1e12, 0, 0])])
  assert.deepEqual(after, before.filter(slot => slot.systemId !== systemId))
  // Names of the others stay, however many are known.
  assert.deepEqual(galaxy.systems(sector, Array.from({ length: 50 }, () => position)), [])
  assert.deepEqual(galaxy.systems(sector, [], [translated(position, [1e12, 0, 0])]), after)
})
