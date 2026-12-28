const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { crew, entity } = require('./crew-fixture.cjs')

/** Change what scanners remember in a stopped world. */
const editScans = change => chunks => chunks.map(chunk => {
  if (chunk.kind !== 'ships') return chunk
  const { scans, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
  return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, scans: change(scans) })).toString('base64') }
})
const read = async ({ client }, section) => (await client.ask({ kind: 'read-chart', section, from: 0 }))

test('a pilot reads what the own scanner measured and saves a route, which stays and flies nothing', { timeout: 120_000 }, async t => {
  const { source: { arrival: { bodyId: planet } } } = await openStarterCatalog(), star = planet.replace(/p00$/, 'star')
  const { world, people, restart, elapse } = await crew(t, ['Pilot', 'Other'])
  const [pilot, other] = people
  await elapse(6)
  for (const { client } of people) await client.see(({ self }) => self.scanner?.powered && self.scanner.chart.bodies !== '0')
  const { result: bodies } = await read(pilot, 'bodies')
  assert.deepEqual(bodies.entries.map(({ id }) => id).sort(), [planet, star].sort())
  const seen = bodies.entries.find(({ id }) => id === star).observed
  const distance = Math.hypot(...seen.positionM), speed = Math.hypot(...seen.velocityMps)
  // The star is as far away as the planet's orbit is wide, and moves across the line of sight.
  assert.ok(distance > 1e9 && distance < 5e11 && speed > 1e3)
  assert.ok(Math.abs(seen.positionM.reduce((sum, value, axis) => sum + value * seen.velocityMps[axis], 0)) < distance * speed * 1e-6)
  assert.ok(BigInt(seen.firstTick) > 0n && BigInt(seen.firstTick) <= BigInt(seen.lastTick))

  const ask = (person, change = {}, operation = randomUUID()) => person.client.ask({ kind: 'record-route', name: 'Homeward', note: 'By night', frameId: seen.frameId, originId: null, destinationId: star, routesRevision: '0', ...change }, operation)
  const ship = () => JSON.stringify([entity(pilot.client, pilot.shipId), pilot.client.last().self.ship.revision, pilot.client.last().self.ship.autopilot])
  const before = ship()
  for (const change of [{ frameId: 'planet:elsewhere' }, { frameId: 'ship:' + pilot.shipId }, { destinationId: 'salimon-fiction:awakening.s000007.p01' }, { destinationId: other.shipId },
    { originId: star }, { routesRevision: '1' }]) assert.equal((await ask(pilot, change)).status, 'rejected')
  const operation = randomUUID(), saved = await ask(pilot, {}, operation)
  assert.equal(saved.status, 'accepted')
  const { route } = saved.result
  assert.deepEqual([route.id, route.name, route.origin.positionM, route.destination.bodyId], ['route:1', 'Homeward', entity(pilot.client, pilot.shipId).position.offsets.map(Number), star])
  // The same request again is the same route, and a request against the old list is late.
  assert.deepEqual((await ask(pilot, {}, operation)).result, saved.result)
  assert.equal((await ask(pilot)).status, 'rejected')
  await pilot.client.see(({ self }) => self.scanner.chart.routes === '1')
  assert.deepEqual((await read(pilot, 'routes')).result.entries, [route])
  assert.equal(ship(), before)
  assert.equal(await world.collection('field_journals').countDocuments({ 'routes.revision': 1 }), 1)

  // Nobody else gets it, and nobody reads or writes a chart away from the own pilot seat.
  assert.equal((await read(other, 'routes')).result.total, 0)
  assert.equal(JSON.stringify(other.client.messages).includes('Homeward'), false)
  // Another start with a checkpoint from before measurements keeps what was known, and invents nothing.
  await restart(0, { seated: person => person === pilot, edit: editScans(scans => Object.fromEntries(Object.entries(scans).map(([id, { pulsedAt, bodies }]) => [id, { pulsedAt, bodies }]))) })
  for (const section of ['bodies', 'routes']) assert.equal((await read(other, section)).status, 'rejected')
  assert.equal((await ask(other)).status, 'rejected')
  assert.deepEqual((await read(pilot, 'routes')).result.entries, [route])
  await elapse(6)
  await pilot.client.see(({ self }) => self.scanner?.powered && BigInt(self.scanner.chart.bodies) > BigInt(seen.lastTick))
  const { result: again } = await read(pilot, 'bodies')
  assert.deepEqual(again.entries.map(({ observed }) => observed.firstTick), [null, null])
  assert.equal((await ask(pilot, { originId: planet, routesRevision: '1' })).result.route.id, 'route:2')
})
