const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { approvedWorlds } = require('../../dist/world/catalog')
const { openWorldBundle } = require('../../dist/world/registry')
const { qualifyStartingWorld, startingWorldDocuments } = require('../../dist/world/starting-world')
const { canonicalDigest } = require('../../dist/universe/canonical')
const { LIGHT_YEAR_M } = require('../../dist/universe/coordinates')
const { NotEnoughBodies, resolveNeighborhood, startingCandidates, startingPlanet } = require('../../dist/universe/neighborhoods')
const { REFERENCE_EPOCH } = require('../../dist/universe/records')
const { epochAfter, universeResolver } = require('../../dist/universe/spatial')
const { sha256 } = require('../world/fixture-worlds.cjs')
const { candidates, computedUniverse } = require('./galaxy-fixture.cjs')

const published = name => readFileSync(join(__dirname, '../../src/world/publications', name), 'utf8')

test('the approved planets come out of the same template byte for byte', async () => {
  for (const { regionId, bodyId, starId, world, motion, environment } of approvedWorlds.bundles.slice(1)) {
    const text = published(world.file), seed = name => new RegExp(`"${name}":\\{"algorithm_version":1,"seed":(\\d+)`).exec(text)[1], values = JSON.parse(text), moves = JSON.parse(published(motion.file))
    const { bundle, files } = await startingWorldDocuments({ regionId, bodyId, starId, recipeDigest: values.recipe_sha256, terrainSeed: seed('terrain'), resourceSeed: seed('resources'), earthDistanceLy: values.starter.earthDistanceLy, radiusM: values.physical.radius_meters,
      massKg: moves.planet_mass_kg, orbitM: moves.semi_major_axis_meters, periodS: moves.period_seconds, starKg: moves.star_mass_kg, starM: moves.star_radius_meters })
    assert.deepEqual(bundle, approvedWorlds.bundles.find(other => other.regionId === regionId))
    for (const file of [world.file, motion.file, environment.file]) assert.equal(files[file], published(file))
  }
})

test('a region holds exactly 5,000 different bodies, always the same ones', async () => {
  const resolver = universeResolver(computedUniverse()), [center] = candidates, { neighborhood, records } = await resolveNeighborhood(resolver, center)
  assert.deepEqual([neighborhood.bodies.length, new Set(neighborhood.bodies.map(([id]) => id)).size, records.length], [5000, 5000, 5000])
  assert.ok(neighborhood.bodies.some(([id]) => id === center) && neighborhood.radiusM < 25 * LIGHT_YEAR_M)
  assert.deepEqual([Object.values(neighborhood.kinds).reduce((sum, count) => sum + count, 0), neighborhood.kinds.system, neighborhood.bases], [5000, undefined, { fictional: 5000 }])
  const again = await resolveNeighborhood(universeResolver(computedUniverse(), { records: 500, sectors: 100, loads: 2, sectorsPerQuery: 4000, systemsPerQuery: 2000 }), center)
  assert.equal(canonicalDigest('neighborhood', again.neighborhood), canonicalDigest('neighborhood', neighborhood))
  // Nothing fills a region that has too little.
  await assert.rejects(resolveNeighborhood(resolver, center, { bodies: 5000, radiusLy: 5, mostLy: 8 }), error => error instanceof NotEnoughBodies && error.found > 0 && error.found < 5000)
  assert.equal((await resolveNeighborhood(resolver, center, { bodies: 300, radiusLy: 2, mostLy: 20 })).records.length, 300)
})

test('the search finds planets that may have a starting zone', async () => {
  const resolver = universeResolver(computedUniverse()), found = []
  for await (const { id } of startingCandidates(resolver, async ids => new Set(ids.filter(id => id === candidates[1])))) if (found.push(id) === 2) break
  // The second one is taken already.
  assert.deepEqual(found, [candidates[0], candidates[2]])
  for (const id of found) {
    const { planet, earthDistanceLy: [nearest, farthest], documents } = await startingPlanet(resolver, id), motion = await resolver.motion(resolver.universe.systemOf(id)), { bundle, source, sites, seeds } = (await qualifyStartingWorld(documents)).world
    assert.ok(nearest >= 40 && farthest <= 75 && nearest < farthest)
    assert.deepEqual([bundle.bodyId, sites.length, String(seeds.terrain), source.terrain.radiusM], [id, 16, planet.seeds.terrain, planet.quantities.radiusM.value])
    // The published circle starts where the planet really is, and keeps its plane.
    const at = motion.between(id, planet.parentId, REFERENCE_EPOCH).positionM, { originM } = source.sampleTtOffsetS(0), size = Math.hypot(...at)
    assert.ok(Math.hypot(...at.map((value, axis) => value / size - originM[axis] / Math.hypot(...originM))) < 1e-9)
    const later = motion.between(id, planet.parentId, epochAfter(REFERENCE_EPOCH, planet.orbit.periodS / 4)).positionM, circle = source.sampleTtOffsetS(planet.orbit.periodS / 4).originM
    assert.ok(Math.hypot(...later.map((value, axis) => value - circle[axis])) < 4 * planet.orbit.eccentricity * size + 1)
  }
  for (const id of ['salimon-fiction:awakening.s000007.p00', candidates[0].replace('.p01', '.a'), candidates[0].replace('.p01', '.p99')]) assert.equal(await startingPlanet(resolver, id), null)
})

test('a planet that could not hold a new run is refused', async () => {
  const { documents } = await startingPlanet(universeResolver(computedUniverse()), candidates[1]), { bundle, files } = documents
  const changed = (part, change) => {
    const text = change(files[bundle[part].file]), next = { bundle: { ...bundle, [part]: { ...bundle[part], digest: sha256(text) } }, files: { ...files, [bundle[part].file]: text } }
    if (part !== 'world') return qualifyStartingWorld(next)
    const motion = files[bundle.motion.file].replace(/"world_sha256":"[a-f0-9]+"/, `"world_sha256":"${next.bundle.world.digest}"`)
    return qualifyStartingWorld({ bundle: { ...next.bundle, motion: { ...bundle.motion, digest: sha256(motion) } }, files: { ...next.files, [bundle.motion.file]: motion } })
  }
  await assert.rejects(changed('world', text => text.replace(/"earthDistanceLy":\[[^\]]+\]/, '"earthDistanceLy":[39,41]')), /Unqualified canonical starting planet/)
  await assert.rejects(changed('world', text => text.replace('"maximumDurability":311040001', '"maximumDurability":40000000')), /pod would not last/)
  await assert.rejects(changed('world', text => text.replace(/"freeQ":\d+/, '"freeQ":100000000')), /pod would not last/)
  // Far too heavy for a Scout.
  await assert.rejects(changed('motion', text => text.replace(/"planet_mass_kg":[\d.e+]+/, '"planet_mass_kg":9e25')), /take off|orbit/)
  await assert.rejects(qualifyStartingWorld({ bundle, files: { ...files, [bundle.environment.file]: files[bundle.environment.file] + ' ' } }), /Unverified/)
  await assert.rejects(qualifyStartingWorld({ bundle, files: {} }), /Missing publication/)
  await openWorldBundle(bundle, async file => files[file])
})
