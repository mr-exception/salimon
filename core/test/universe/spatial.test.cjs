const assert = require('node:assert/strict')
const { readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { AU_M, LIGHT_YEAR_M, SECTOR_M, SUN, distanceBetween, offsetBetween, sectorCorner, sectorKey, sectorOf, translated } = require('../../dist/universe/coordinates')
const { systemMotion } = require('../../dist/universe/ephemeris')
const { fictionDefinition, fictionalGalaxy } = require('../../dist/universe/fiction')
const { REFERENCE_EPOCH } = require('../../dist/universe/records')
const { comesWithin, epochAfter, limiter, sharedCache, universeResolver } = require('../../dist/universe/spatial')

const galaxy = fictionalGalaxy(fictionDefinition([])), center = translated(SUN, [60 * LIGHT_YEAR_M, 0, 0]), year = 31_557_600
/** The recipe alone, without a database, and with systems of our own. */
function universe(own = []) {
  const slots = new Map(), calls = { systems: 0, motion: 0 }
  const made = sector => galaxy.systems(sector, []).map(slot => { slots.set(slot.systemId, slot); return { id: slot.systemId, position: slot.position } })
  return { calls,
    async systems(sector) { calls.systems++; return [...made(sector), ...own.filter(([system]) => sectorKey(sectorOf(system.state.position)) === sectorKey(sector)).map(([{ id, state }]) => ({ id, position: state.position }))] },
    async motion(id) {
      calls.motion++
      const mine = own.find(([system]) => system.id === id)
      if (mine) return systemMotion(mine)
      const place = galaxy.locate(id), slot = place && galaxy.systems(place.sector, []).find(({ systemId }) => systemId === place.systemId)
      return slot ? systemMotion(galaxy.bodies(slot)) : null
    },
    systemOf: id => galaxy.locate(id)?.systemId ?? null, byId: async () => null }
}
const nearby = async () => {
  const source = universe(), { systems } = await universeResolver(source).systemsNear(center, 15 * LIGHT_YEAR_M, REFERENCE_EPOCH)
  return { source, systems }
}

test('a system that moved into another sector keeps its name and is found once', async () => {
  const { systems } = await nearby(), resolver = universeResolver(universe())
  let crossed = 0
  for (const seconds of [900 * year, -900 * year]) for (const { id } of systems) {
    const epoch = epochAfter(REFERENCE_EPOCH, seconds), { position } = (await resolver.motion(id)).galactic(epoch)
    if (sectorKey(sectorOf(position)) === sectorKey(galaxy.locate(id).sector)) continue
    crossed++
    const found = await resolver.systemsNear(position, 0.01 * LIGHT_YEAR_M, epoch)
    assert.deepEqual(found.systems.map(system => system.id), [id])
  }
  assert.ok(crossed > 3, String(crossed))
})

test('a query at any time gives exactly what every single system says', async () => {
  const resolver = universeResolver(universe()), all = await resolver.systemsNear(center, 30 * LIGHT_YEAR_M, REFERENCE_EPOCH)
  for (const [seconds, corner] of [[0, center], [200 * year, center], [-200 * year, sectorCorner(sectorOf(center))]]) {
    const epoch = epochAfter(REFERENCE_EPOCH, seconds), radius = 10 * LIGHT_YEAR_M, expected = []
    for (const { id } of all.systems) { const { position } = (await resolver.motion(id)).galactic(epoch); if (distanceBetween(position, corner) <= radius) expected.push(id) }
    const { systems } = await resolver.systemsNear(corner, radius, epoch)
    assert.deepEqual(systems.map(({ id }) => id).sort(), expected.sort())
    assert.ok(systems.length > 5 && systems.every(({ distanceM }, index) => !index || distanceM >= systems[index - 1].distanceM))
  }
})

test('a fast way meets exactly the bodies that are there at that moment', async () => {
  const resolver = universeResolver(universe()), { systems } = await resolver.systemsNear(center, 15 * LIGHT_YEAR_M, REFERENCE_EPOCH), start = epochAfter(REFERENCE_EPOCH, 3.3 * year), hour = 3600
  let tried = 0
  for (const { id } of systems.slice(0, 12)) {
    const motion = await resolver.motion(id), target = motion.records.find(({ kind }) => kind === 'moon') ?? motion.records.find(({ kind }) => kind === 'minor')
    // A straight way in an hour that passes the body at half time, 1,000 km from its centre, at 10% of the speed of light.
    const { position } = motion.at(target.id, epochAfter(start, hour / 2)), side = [0, 1e6, 0], way = [3e7 * hour / 2, 0, 0]
    const sweep = { from: translated(position, side.map((value, axis) => value - way[axis])), to: translated(position, side.map((value, axis) => value + way[axis])), start, end: epochAfter(start, hour), radiusM: 1.2e6 }
    const met = await resolver.sweep(sweep)
    assert.ok(met.bodies.some(body => body.id === target.id), target.id)
    assert.deepEqual(met.uncertain, [])
    // The same way a day later meets nothing there, because the system is gone.
    const late = await resolver.sweep({ ...sweep, start: epochAfter(start, 86_400), end: epochAfter(start, 86_400 + hour) })
    assert.ok(!late.bodies.some(body => body.id === target.id))
    // Anything that it names really is that near at some moment of a dense sample.
    for (const { id: other } of met.bodies.filter(body => body.id !== target.id)) {
      const closest = Math.min(...Array.from({ length: 2001 }, (_, step) => { const at = step / 2000 * hour; return distanceBetween(motion.at(other, epochAfter(start, at)).position, translated(sweep.from, way.map(value => 2 * value * at / hour))) }))
      assert.ok(closest < 1.2e6 + 3e7 * hour / 2000, other)
    }
    tried++
  }
  assert.ok(tried >= 10)
  // Staying at one place works too.
  const motion = await resolver.motion(systems[0].id), star = motion.records.find(({ kind }) => kind === 'star'), at = motion.at(star.id, start).position
  assert.ok((await resolver.sweep({ from: at, to: at, start, end: start, radiusM: 1 })).bodies.some(({ id }) => id === star.id))
  await assert.rejects(resolver.sweep({ from: at, to: center, start, end: start, radiusM: 1 }), RangeError)
  await assert.rejects(resolver.systemsNear(center, 1000 * LIGHT_YEAR_M, start), RangeError)
})

test('what has no known motion is never taken for free space', async () => {
  const id = 'salimon-real:x', none = { name: null, state: null, orbit: null, quantities: {}, seeds: {}, documents: [] }, corner = translated(sectorCorner(sectorOf(center)), [1, 1, 1].map(part => part * SECTOR_M / 2))
  const system = velocityMps => [{ schema: 1, ...none, id, kind: 'system', systemId: id, parentId: null, basis: 'inferred', aliases: [], state: { frame: 'galactocentric-v1', epoch: REFERENCE_EPOCH, position: corner, velocityMps, basis: 'inferred', from: 'x', errorM: 1 } },
    { schema: 1, ...none, id: id + '.a', kind: 'star', systemId: id, parentId: id, basis: 'observed', aliases: [] }, { schema: 1, ...none, id: id + '.p1', kind: 'planet', systemId: id, parentId: id + '.a', basis: 'observed', aliases: [] }]
  const later = epochAfter(REFERENCE_EPOCH, year), query = { from: corner, to: corner, start: later, end: later, radiusM: 1e9 }
  const lost = universeResolver(universe([system(null)]))
  assert.deepEqual((await lost.sweep(query)).uncertain, [{ id, systemId: id, kind: 'system', reason: 'no_velocity' }])
  assert.deepEqual((await lost.systemsNear(corner, 1e9, later)).uncertain, [id])
  assert.deepEqual((await lost.systemsNear(corner, 1e9, REFERENCE_EPOCH)).systems.map(found => found.id), [id])
  // A planet on an unknown orbit could be anywhere near its star, and nowhere else.
  const still = universeResolver(universe([system([0, 0, 0])])), met = await still.sweep(query)
  assert.deepEqual([met.bodies.map(body => body.id), met.uncertain.map(body => [body.id, body.reason])], [[id + '.a'], [[id + '.p1', 'no_orbit']]])
  const aside = translated(corner, [3000 * AU_M, 0, 0])
  assert.deepEqual(await still.sweep({ ...query, from: aside, to: aside }), { bodies: [], uncertain: [] })
})

test('a closest approach is never missed', () => {
  // A needle of 1 m in a day at 300 km/s.
  const pass = (miss, moment) => seconds => Math.hypot(miss, 3e5 * (seconds - moment))
  for (const moment of [0, 1, 43_210.123, 86_400]) {
    assert.equal(comesWithin(pass(0.9, moment), 3e5, 86_400, 1), true)
    assert.equal(comesWithin(pass(5, moment), 3e5, 86_400, 1), false)
  }
  assert.equal(comesWithin(() => 10, 0, 86_400, 9), false)
  // Out of steps it says yes.
  assert.equal(comesWithin(pass(5, 777.7), 3e5, 86_400, 1, 3), true)
})

test('the memory is bounded and shared, and a failed load is tried again', async () => {
  const source = universe(), resolver = universeResolver(source, { records: 300, sectors: 50, loads: 2, sectorsPerQuery: 4000, systemsPerQuery: 2000 }), first = await resolver.systemsNear(center, 12 * LIGHT_YEAR_M, REFERENCE_EPOCH)
  const { systems, sectors } = resolver.counts()
  assert.ok(systems.weight <= 300 && systems.evictions > 0 && sectors.weight <= 50 && sectors.evictions > 0)
  // What was dropped comes back the same.
  assert.deepEqual(await resolver.systemsNear(center, 12 * LIGHT_YEAR_M, REFERENCE_EPOCH), first)
  const wide = universeResolver(universe()), many = await Promise.all(Array.from({ length: 5 }, () => wide.systemsNear(center, 8 * LIGHT_YEAR_M, REFERENCE_EPOCH)))
  for (const answer of many) assert.deepEqual(answer, many[0])
  assert.equal(wide.counts().systems.misses, wide.counts().systems.entries)

  let fail = true
  const cache = sharedCache(10, () => 1), load = async () => { if (fail) throw Error('changed'); return 1 }
  await Promise.all([cache.get('a', load), cache.get('a', load)].map(answer => assert.rejects(answer, /changed/)))
  fail = false
  assert.equal(await cache.get('a', load), 1)
  let running = 0, most = 0
  const limited = limiter(3)
  await Promise.all(Array.from({ length: 20 }, () => limited(async () => { most = Math.max(most, ++running); await new Promise(resolve => setImmediate(resolve)); running-- })))
  assert.equal(most, 3)
  const broken = universeResolver({ ...universe(), systems: async () => { throw Error('Catalog sector is incomplete') } })
  await assert.rejects(broken.systemsNear(center, LIGHT_YEAR_M, REFERENCE_EPOCH), /incomplete/)
  assert.equal(await wide.byId('salimon-fiction:mw1.3510_0_0.s0999.a'), null)
  const [{ id }] = many[0].systems
  assert.equal((await wide.byId(id + '.a')).kind, 'star')
})

test('time and places stay exact', () => {
  assert.deepEqual(epochAfter({ day: 5, nanos: 1, scale: 'tt' }, 86_400 * 3 + 0.5), { day: 8, nanos: 500_000_001, scale: 'tt' })
  assert.deepEqual(epochAfter({ day: 5, nanos: 1, scale: 'tt' }, -0.5), { day: 4, nanos: 86_399_500_000_001, scale: 'tt' })
  assert.ok(Math.hypot(...offsetBetween(SUN, SUN)) === 0)
})

test('scanners and charts do not know the catalog', () => {
  const root = join(__dirname, '../../src')
  for (const name of readdirSync(root, { recursive: true }).filter(name => /^(?:exploration|online|gameplay-network)\/.*\.ts$/.test(name))) assert.doesNotMatch(readFileSync(join(root, name), 'utf8'), /universe\/(?:spatial|universe|store|fiction|ephemeris)'/, name)
})
