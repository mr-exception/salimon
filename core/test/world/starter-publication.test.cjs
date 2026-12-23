const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { openStarterCatalog, starterWorldPublication, supersededStarterPublication } = require('../../dist/world/catalog.js')

const read = (name, version) => readFileSync(
  join(__dirname, `../../src/world/publications/starter-zone-s000007${name}-v${version}.json`), 'utf8').replace(/\n$/, '')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const seed = bytes => /"seed":(\d+)/.exec(bytes)[1]
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

test('starter version 2 only adds sites and outcrops to the unchanged version 1 world', () => {
  const [before, after] = [1, 2].map(version => read('', version))
  const [motionBefore, motionAfter] = [1, 2].map(version => read('-motion', version))
  assert.deepEqual([sha256(before), sha256(motionBefore)],
    [supersededStarterPublication.worldDigest, supersededStarterPublication.motionDigest])
  assert.deepEqual([sha256(after), sha256(motionAfter)],
    [starterWorldPublication.worldDigest, starterWorldPublication.motionDigest])
  assert.equal(seed(after), seed(before))
  const old = JSON.parse(before)
  const current = JSON.parse(after)
  assert.deepEqual(current.starter.sites.slice(0, 2), old.starter.sites)
  assert.deepEqual(current.resources.outcrops.slice(0, 4), old.resources.outcrops)
  current.revision = old.revision
  current.starter.sites = old.starter.sites
  current.resources.outcrops = old.resources.outcrops
  assert.deepEqual(current, old)
  assert.deepEqual({ ...JSON.parse(motionAfter), world_sha256: '' }, { ...JSON.parse(motionBefore), world_sha256: '' })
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
