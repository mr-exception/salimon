const assert = require('node:assert/strict')
const { test } = require('node:test')
const { celestialReader } = require('../../dist/admin/celestial')
const { openStarterCatalog, starterWorldPublication } = require('../../dist/world/catalog')
const { adminCore } = require('./fixture.cjs')

const star = 'salimon-fiction:awakening.s000007.star', planet = 'salimon-fiction:awakening.s000007.p00', station = 's000007-orbital-1'

test('the published bodies have the values of the publication that the game runs', { timeout: 40_000 }, async t => {
  const core = await adminCore(t), { page } = await core.member('ada', 'viewer')
  const list = (await page.get('celestial-bodies')).body
  assert.deepEqual([list.items.map(({ id, type, parentId }) => [id, type, parentId]), list.nextCursor], [[[station, 'station', planet], [planet, 'planet', star], [star, 'star', null]], null])
  const ids = async query => (await page.get('celestial-bodies?' + query)).body.items.map(({ id }) => id)
  assert.deepEqual([await ids('parent=' + star), await ids('type=station'), await ids('id=salimon&type=star'), await ids('parent=nothing')], [[planet], [station], [star], []])

  const { source, station: published } = await openStarterCatalog(), one = async id => (await page.get('celestial-bodies/' + id)).body
  const { bodies, originM } = source.sampleTtOffsetS(0), G = 6.67430e-11, body = await one(planet), sun = await one(star), hall = await one(station)
  for (const real of bodies) {
    const { massKg, radiusM } = real.id === star ? sun : body
    assert.deepEqual([G * massKg, radiusM], [real.muM3PerS2, real.radiusM])
  }
  // No digit is lost on the way.
  assert.deepEqual([body.orbit.radiusM, body.orbit.periodS, body.orbit.epoch], [63770005917.56689, 13536331.781258062, { day: 20454, nanos: 69184000000, scale: 'tt' }])
  assert.deepEqual(body.orbit.axes[0].map(axis => axis * body.orbit.radiusM), originM)
  assert.deepEqual([body.climate, body.outcrops, body.landingSites, body.surfacePressurePa, body.spinRadPerS], [{ equatorC: 24, poleC: -76, radiation: 1, toxicity: 0 }, 32, 16, 0, 0])
  const start = published.poseAt(0).positionM, later = published.poseAt(hall.orbit.periodS).positionM
  assert.ok(Math.abs(Math.hypot(...start) - hall.orbit.radiusM) < 1e-6 && Math.hypot(...start.map((value, axis) => value - later[axis])) < 1e-3)
  // Nothing is made up for what a station does not publish.
  assert.deepEqual([hall.massKg, hall.radiusM, hall.climate, hall.ports], [null, null, null, ['north', 'east', 'south', 'west']])
  assert.deepEqual(body.publications, [{ kind: 'world', digest: starterWorldPublication.worldDigest }, { kind: 'motion', digest: starterWorldPublication.motionDigest }])
  assert.equal(sun.orbit, null)

  const documents = (await page.get('world-publications?limit=4')).body, rest = (await page.get('world-publications?limit=100&cursor=' + documents.nextCursor)).body
  assert.deepEqual([documents.items.length, rest.items.length, rest.nextCursor], [4, 6, null])
  assert.equal(new Set([...documents.items, ...rest.items].map(({ id }) => id)).size, 10)
  assert.equal((await page.get('world-publications?status=current')).body.items.length, 4)

  for (const id of ['earth', 'salimon-fiction:awakening']) assert.equal((await page.get('celestial-bodies/' + id)).status, 404)
  for (const path of ['celestial-bodies?type=moon', 'celestial-bodies?id=s', 'celestial-bodies?sort=massKg', 'celestial-bodies?limit=101', 'world-publications?status=draft', 'celestial-bodies?cursor=' + documents.nextCursor])
    assert.equal((await page.get(path)).status, 400, path)
  for (const path of ['celestial-bodies', 'celestial-bodies/' + star, 'world-publications']) assert.equal((await core.browser().request('GET', '/admin/' + path)).status, 401, path)
})

test('a catalog that cannot be verified is unavailable, and is read again later', { timeout: 40_000 }, async t => {
  let broken = true
  const core = await adminCore(t, { catalog: async () => {
    if (broken) throw Error('Unverified')
    return { bodies: [], documents: [] }
  } }), { page } = await core.member('ada', 'viewer')
  const answer = await page.get('celestial-bodies')
  assert.deepEqual([answer.status, answer.headers.get('retry-after')], [503, '5'])
  assert.doesNotMatch(JSON.stringify(answer.body), /Unverified/)
  broken = false
  assert.deepEqual((await page.get('celestial-bodies')).body, { items: [], nextCursor: null })
})

test('pages of the catalog join without a gap', async () => {
  const bodies = Array.from({ length: 7 }, (_, number) => ({ id: 'body-' + number, type: 'planet', parentId: 'star', revision: 'r' })), reader = celestialReader(async () => ({ bodies, documents: [] })), seen = []
  for (let cursor; ;) {
    const { items, nextCursor } = await reader.bodies({ limit: '3', ...(cursor && { cursor }) })
    seen.push(...items.map(({ id }) => id))
    if (!nextCursor) break
    cursor = nextCursor
  }
  assert.deepEqual(seen, bodies.map(({ id }) => id))
})
