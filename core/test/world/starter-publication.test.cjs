const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { openStarterCatalog, starterWorldPublication, supersededStarterPublications } = require('../../dist/world/catalog.js')
const { SCOUT_MODULE_BALANCE } = require('../../dist/ship/scout-modules.js')
const { SCOUT_FUEL_CATALOG_VERSION, scoutFuelCatalog } = require('../../dist/power/scoutFuelCatalog.js')

const read = (name, version) => readFileSync(
  join(__dirname, `../../src/world/publications/starter-zone-s000007${name}-v${version}.json`), 'utf8').replace(/\n$/, '')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const seed = bytes => /"seed":(\d+)/.exec(bytes)[1]
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

test('every starter version keeps the terrain, motion, sites and outcrops of the ones before it', () => {
  const versions = [1, 2, 3, 4].map(version => ({ bytes: read('', version), motion: read('-motion', version) }))
  assert.deepEqual(versions.map(({ bytes, motion }) => [sha256(bytes), sha256(motion)]),
    [...supersededStarterPublications, starterWorldPublication].map(({ worldDigest, motionDigest }) => [worldDigest, motionDigest]))
  for (const { bytes, motion } of versions) {
    assert.equal(seed(bytes), seed(versions[0].bytes))
    assert.deepEqual({ ...JSON.parse(motion), world_sha256: '' }, { ...JSON.parse(versions[0].motion), world_sha256: '' })
  }
  const [first, second, third, fourth] = versions.map(({ bytes }) => JSON.parse(bytes))
  assert.deepEqual(second.starter.sites.slice(0, 2), first.starter.sites)
  assert.deepEqual(second.resources.outcrops.slice(0, 4), first.resources.outcrops)
  assert.deepEqual({ ...second, revision: first.revision, resources: { ...second.resources, outcrops: first.resources.outcrops },
    starter: { ...second.starter, sites: first.starter.sites } }, first)
  const { manifest } = second.starter
  assert.deepEqual({ ...third, revision: second.revision, starter: { ...third.starter, manifest: { ...third.starter.manifest,
    id: manifest.id, core: manifest.core } } }, second)
  const { id, pod } = third.starter.manifest
  assert.deepEqual({ ...fourth, revision: third.revision, starter: { ...fourth.starter, manifest: { ...fourth.starter.manifest, id, pod } } }, third)
})

test('a new Scout gets the approved Core, fuel yields and pod', async () => {
  const { world } = await openStarterCatalog()
  const { core: { power, maxWatts, systemsWatts }, pod } = world.starter.manifest
  const { podWatts, podLifeDays } = SCOUT_MODULE_BALANCE
  // One tick more, because a pod stops when nothing is left.
  assert.deepEqual(pod, { watts: podWatts, wearPerTick: 1, maximumDurability: podLifeDays * 86_400 * 60 + 1, priority: 1 })
  assert.deepEqual([power.capacityQ, power.freeQ + power.safetyQ, power.safetyTargetQ, power.safetyQ].map(quanta => quanta / 60),
    [60e9, 45e9, 3e9, 3e9])
  assert.deepEqual([maxWatts, systemsWatts], [20e6, 5000])
  const fuel = scoutFuelCatalog(SCOUT_FUEL_CATALOG_VERSION)
  assert.deepEqual(['mineral', 'biomass'].map(item => fuel.get(item).yieldJoules), [500e6, 1e9])
})

test('the starter zone publishes sixteen separate sites on level ground with their own resources', async () => {
  const { source, world } = await openStarterCatalog()
  const { sites, siteClearanceM } = world.starter
  assert.equal(sites.length, 16)
  assert.equal(new Set(sites.map(site => site.id)).size, 16)
  assert.equal(new Set(sites.flatMap(site => site.resources)).size, 32)
  assert.equal(new Set(world.resources.outcrops.map(outcrop => outcrop.id)).size, 32)
  for (const [index, site] of sites.entries()) {
    assert.ok(Math.hypot(...site.scout) + siteClearanceM <= source.arrival.authoredCapRadiusM, site.id)
    for (const point of [site.scout, site.avatar]) assert.equal(source.terrain.elevationM(source.terrain.surfacePointM(point)), 0)
    for (const other of sites.slice(0, index)) {
      assert.ok(distance(site.scout, other.scout) > 2 * siteClearanceM, `${site.id} overlaps ${other.id}`)
    }
  }
})
