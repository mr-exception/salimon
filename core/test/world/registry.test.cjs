const assert = require('node:assert/strict')
const { readFileSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { approvedWorlds, openCelestialCatalog, publishedWorlds, starterWorldPublication } = require('../../dist/world/catalog')
const { openWorldRegistry, registryReference } = require('../../dist/world/registry')
const { forecastFlight, readyForTakeoff, SCOUT_FLIGHT, stepFlight } = require('../../dist/flight/scout-flight')
const { fixtureWorlds, planets, publishApproved, sha256 } = require('./fixture-worlds.cjs')

/** Change one document of the second planet and pin the changed bytes, so that only its content can be refused. */
function changed(t, part, change) {
  const { root, registry } = fixtureWorlds(t), bundle = structuredClone(registry.bundles[1]), rewrite = (document, edit) => {
    const bytes = edit(readFileSync(join(root, document.file), 'utf8'))
    writeFileSync(join(root, document.file), bytes)
    document.digest = sha256(bytes)
  }
  rewrite(bundle[part], change)
  if (part === 'world') rewrite(bundle.motion, text => text.replace(/"world_sha256":"[a-f0-9]+"/, `"world_sha256":"${bundle.world.digest}"`))
  return openWorldRegistry({ ...registry, bundles: [bundle] }, root)
}

test('the published registry holds today’s planet with its documents unchanged', async () => {
  const { reference, worlds } = await openWorldRegistry(publishedWorlds)
  assert.deepEqual(worlds.map(({ source, seeds, station }) => [source.worldRevision, source.worldDigest, source.motionDigest, seeds.terrain, seeds.resources, station.id]),
    [[...Object.values(starterWorldPublication), 3234913282046030573n, 6063854620541110516n, 's000007-orbital-1']])
  assert.deepEqual(reference, registryReference(publishedWorlds))
})

test('one reader opens several planets, each with its own ground, motion, conditions and sites', async t => {
  const { root, registry } = fixtureWorlds(t), { reference, worlds } = await openWorldRegistry(registry, root), again = await openWorldRegistry(registry, root)
  assert.notEqual(reference.digest, registryReference(publishedWorlds).digest)
  assert.deepEqual(again.reference, reference)
  assert.deepEqual(worlds.map(({ source }) => source.arrival.bodyId), registry.bundles.map(({ bodyId }) => bodyId))
  const slope = [3, 1, 2]
  for (const values of [({ source }) => source.terrain.elevationM(slope), ({ source }) => source.terrain.radiusM, ({ source }) => source.sampleTtOffsetS(1e6).originM[2],
    ({ environment }) => JSON.stringify(environment.climateAt([0, -1, 5]))]) {
    assert.equal(new Set(worlds.map(values)).size, 3)
    assert.deepEqual(again.worlds.map(values), worlds.map(values))
  }
  // Both are larger than what `JSON.parse` keeps.
  for (const { bundle: { regionId }, seeds, source } of worlds.slice(1)) {
    const { terrainSeed, resourceSeed } = planets[regionId]
    assert.deepEqual([seeds.terrain, source.terrain.seed, seeds.resources].map(String), [terrainSeed, terrainSeed, resourceSeed])
    assert.notEqual(String(Number(terrainSeed)), terrainSeed)
  }
  assert.deepEqual(worlds.map(({ station }) => station?.id ?? null), ['s000007-orbital-1', null, 'starter-s000007-p01-orbital-1'])
  for (const world of worlds) {
    assert.equal(world.sites.length, 16)
    for (const site of world.sites) assert.deepEqual(site.supplies.map(({ itemGrams }) => itemGrams > 0), [true, true])
  }
})

test('the three new planets are published as the cohort gives them, with today’s conditions, and are not open yet', async t => {
  const { root } = fixtureWorlds(t), made = publishApproved(root)
  assert.deepEqual(approvedWorlds.bundles, [...publishedWorlds.bundles, ...made])
  const { worlds: [today, ...added] } = await openWorldRegistry(approvedWorlds)
  assert.deepEqual(added.map(({ sites, station }) => [sites.length, station]), [[16, null], [16, null], [16, null]])
  for (const { environmentPublication: { safe, outside }, world: { starter } } of added) {
    assert.deepEqual([safe, outside], [today.environmentPublication.safe, today.environmentPublication.outside])
    const { id, startingPlanetIds, ...supplies } = starter.manifest, { id: _, startingPlanetIds: __, ...given } = today.world.starter.manifest
    assert.deepEqual(supplies, given)
  }
  assert.deepEqual((await openCelestialCatalog()).startingPlanets.map(({ regionId }) => regionId), ['starter-s000007'])
})

test('a Scout with the approved values takes off, orbits and lands on each planet, also with 5% weaker engines', async () => {
  const { worlds } = await openWorldRegistry(approvedWorlds)
  for (const { bundle, source, sites, flight: kernel, world } of worlds) {
    const { muM3PerS2 } = source.sampleTtOffsetS(0).bodies.find(({ id }) => id === bundle.bodyId)
    const flown = factor => ({ frameId: kernel.frameId, muM3PerS2, kernel: { ...kernel, step: (state, seconds, thrust) =>
      kernel.step(state, seconds, thrust && { ...thrust, powerW: thrust.powerW * factor, fundedJ: thrust.powerW * factor * seconds }) } })
    const nominal = flown(1), site = source.terrain.surfacePointM(sites[0].scout), pause = async () => {}
    const start = readyForTakeoff(site, nominal, SCOUT_FLIGHT.dryMassKg, 3e7), up = await forecastFlight(start, nominal, pause)
    assert.ok(up, bundle.regionId)
    for (const factor of [1, 0.95]) {
      const on = flown(factor), fly = (flight, budget) => {
        let spent = 0, step
        do { step = stepFlight(step?.flight ?? flight, on, 15, quanta => (spent += quanta) <= budget) } while (step.kind === 'flying' && step.flight.program)
        return step
      }
      const orbit = fly(start, up.reserveQ).flight
      assert.equal(orbit.orbiting, true, bundle.regionId)
      const landing = { ...orbit, program: { kind: 'landing' } }, down = await forecastFlight(landing, nominal, pause)
      const end = fly(landing, down.reserveQ)
      assert.deepEqual([end.kind, end.speedMps < SCOUT_FLIGHT.maxTouchdownMps], ['landed', true], bundle.regionId)
      // The start charge pays for the way there and back.
      assert.ok(up.reserveQ + down.reserveQ < world.starter.manifest.core.power.freeQ, bundle.regionId)
    }
  }
})

test('a registry with anything missing, changed, doubled or mixed does not open', async t => {
  const { root, registry } = fixtureWorlds(t), [first, second, third] = registry.bundles
  const refused = (bundles, reason, more = {}) => assert.rejects(openWorldRegistry({ ...registry, bundles, ...more }, root), reason)
  await refused([], /Unsupported world registry/)
  await refused([first], /Unsupported world registry/, { version: 2 })
  await refused([first, first], /repeated body/)
  await refused([first, { ...second, regionId: first.regionId }], /repeated region/)
  await refused([first, { ...second, environment: first.environment }], /repeated document/)
  await refused([{ ...second, world: first.world }], /does not match world/)
  await refused([{ ...second, motion: third.motion }], /does not match world/)
  await refused([{ ...second, environment: third.environment }], /another world/)
  await refused([{ ...third, station: first.station }], /another world/)
  await refused([{ ...second, starId: first.starId }], /does not match its bundle/)
  await refused([{ ...second, regionId: 'elsewhere' }], /does not match its bundle/)
  await refused([{ ...second, world: { ...second.world, revision: 'other' } }], /does not match its bundle/)
  await refused([{ ...second, world: { ...second.world, digest: first.world.digest } }], /Unverified/)
  await refused([{ ...second, environment: { ...second.environment, digest: '0'.repeat(64) } }], /Unverified/)
  await refused([{ ...second, motion: { ...second.motion, file: '../' + second.motion.file } }], /Invalid publication file/)
  writeFileSync(join(root, second.world.file), readFileSync(join(root, second.world.file), 'utf8').replace('"ridge_frequency":6', '"ridge_frequency":7'))
  await refused([second], /Unverified/)
  rmSync(join(root, third.motion.file))
  await refused([third], /ENOENT/)
})

test('a world that is pinned but cannot hold new runs does not open', async t => {
  const edit = change => text => {
    // The seeds have to survive.
    const marked = text.replace(/"seed":(\d+)/g, '"seed":"$1"'), world = JSON.parse(marked)
    change(world)
    return JSON.stringify(world).replace(/"seed":"(\d+)"/g, '"seed":$1')
  }
  const refused = (change, reason) => assert.rejects(changed(t, 'world', edit(change)), reason)
  await changed(t, 'world', edit(() => {}))
  await refused(({ starter }) => { starter.earthDistanceLy = [39.9, 41] }, /Unqualified canonical starting planet/)
  await refused(({ starter }) => { starter.earthDistanceLy = [74, 75.1] }, /Unqualified canonical starting planet/)
  await refused(({ starter }) => { starter.sites[1].scout[0] = starter.sites[1].avatar[0] = -10 }, /footprint/)
  await refused(({ starter }) => { starter.sites[0].resources.pop() }, /Missing starter resource/)
  await refused(({ starter }) => { starter.sites[0].resources[1] = starter.sites[1].resources[1] }, /resource path/)
  await refused(({ starter }) => { starter.environment.temperatureC = -40 }, /Environment does not match/)
  await refused(({ starter }) => { starter.manifest.startingPlanetIds = ['salimon-fiction:awakening.s000007.p00'] }, /does not match its bundle/)
  await refused(world => { world.terrain.seed = '18446744073709551616' }, /seed/)
  await refused(world => { world.resources.seed = world.terrain.seed }, /Unsupported seeds/)
  await refused(world => { world.physical.radius_meters += 1 }, /does not match its bundle/)
  await assert.rejects(changed(t, 'motion', text => text.replace('"day":20454', '"day":20455')).then(({ worlds }) => {
    const { root, registry } = fixtureWorlds(t), moved = structuredClone(registry.bundles[1])
    const bytes = readFileSync(join(root, moved.motion.file), 'utf8').replace('"day":20454', '"day":20455')
    writeFileSync(join(root, moved.motion.file), bytes)
    moved.motion.digest = sha256(bytes)
    assert.equal(worlds.length, 1)
    return openWorldRegistry({ ...registry, bundles: [registry.bundles[0], moved] }, root)
  }), /one reference epoch/)
})

test('the catalog for staff lists every planet, its star once and no seed', async t => {
  const { root, registry } = fixtureWorlds(t), { bodies, documents, startingPlanets } = await openCelestialCatalog(registry, root)
  assert.deepEqual(bodies.map(({ id, parentId }) => [id.replace('salimon-fiction:awakening.', ''), parentId?.replace('salimon-fiction:awakening.', '') ?? null]), [
    ['s000007.star', null], ['s000007.p00', 's000007.star'], ['s000007-orbital-1', 's000007.p00'], ['s000006.star', null], ['s000006.p00', 's000006.star'],
    ['s000007.p01', 's000007.star'], ['starter-s000007-p01-orbital-1', 's000007.p01']])
  assert.equal(documents.filter(({ status }) => status === 'current').length, 4 + 3 + 4)
  assert.deepEqual(startingPlanets.map(({ regionId, siteIds }) => [regionId, siteIds.length]), registry.bundles.map(({ regionId }) => [regionId, 16]))
  assert.doesNotMatch(JSON.stringify(bodies), /seed|recipe/)
})
