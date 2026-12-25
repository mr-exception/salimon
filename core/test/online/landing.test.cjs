const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, newCharacter, prepare } = require('./cargo-fixture.cjs')
const { online, rewriteCheckpoint, wholeZone } = require('./fixture.cjs')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { openGround } = require('../../dist/world/ground')

const entity = (client, id) => client.last().entities.find(entry => entry.id === id)
const positionOf = (client, id) => entity(client, id).position.offsets.map(Number)
const distance = (a, b) => Math.hypot(...a.map((value, axis) => value - b[axis]))
/** The other ships and wrecks. Every scanner also shows the station. */
const contacts = client => client.last().entities.filter(({ kind, contact }) => kind === 'scanner-contact' && contact.as !== 'station')
const closeDoors = chunks => chunks.map(chunk => {
  if (chunk.kind !== 'ships') return chunk
  const { version, entries } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
  return { ...chunk, payload: Buffer.from(JSON.stringify({ version, entries: entries.map(ship => ({ ...ship, door: 'closed' })) })).toString('base64') }
})

test('a Scout lands on a chosen site, its pilot walks there, and it returns to its place in the starting zone', { timeout: 120_000 }, async t => {
  const world = await online(t, { visibility: wholeZone }), { source: { terrain } } = await openStarterCatalog()
  const ground = openGround({ radiusM: terrain.radiusM, zoneLimitM: 79.99, outerLimitM: 600 })
  let core = await world.start()
  const settler = await newCharacter(core, await world.account('Settler')), neighbour = await newCharacter(core, await world.account('Neighbour'))
  const both = [settler, neighbour]
  for (const person of both) await prepare(world, person, { kind: 'ship-local', supportId: person.shipId, position: [.9, 0, -3.6] })
  const board = async person => {
    person.client = await core.connect(await person.account.login())
    await person.client.ask({ kind: 'enter' })
    await person.client.see(({ self }) => self?.ship)
    assert.equal((await act(person.client, 'sit', person.shipId + ':cockpit')).status, 'accepted')
  }
  const restart = async (seconds, edit) => {
    assert.equal(await core.close(), undefined)
    if (edit) await rewriteCheckpoint(world, { edit })
    world.skip(Math.ceil(seconds))
    core = await world.start()
  }
  const fly = ({ client }, program, site) => client.ask({ kind: 'start-flight', program, ...(site && { site }), shipRevision: client.last().self.ship.revision })
  const plan = ({ client }, site) => client.ask({ kind: 'forecast-flight', program: 'landing', ...(site && { site }) })
  const flight = ({ client, shipId }) => entity(client, shipId).flight

  await restart(0, closeDoors)
  for (const person of both) await board(person)
  // Pulses found the planet, the star and the other Scout, whose identity they do not tell.
  await world.elapse(core, 6)
  for (const { client } of both) await client.see(({ self }) => self.scanner?.powered && contacts(client).length)
  assert.deepEqual(settler.client.last().self.scanner.bodies.map(id => id.split('.').at(-1)).sort(), ['p00', 'star'])
  const [parked, ...others] = contacts(settler.client)
  assert.deepEqual([parked.contact, others], [{ as: 'ship' }, []])
  assert.deepEqual(parked.position, entity(settler.client, neighbour.shipId).position)
  const seen = JSON.stringify(contacts(settler.client))
  for (const secret of [neighbour.shipId, neighbour.runId, 'Neighbour']) assert.equal(seen.includes(secret), false)
  assert.notEqual(parked.id, contacts(neighbour.client)[0].id)
  assert.equal((await fly(settler, 'takeoff', 'home')).status, 'rejected')
  let seconds = 0
  for (const person of both) seconds = Math.max(seconds, (await fly(person, 'takeoff')).result.seconds)
  await restart(seconds)
  for (const person of both) await board(person)

  // A site is judged before anything starts, and a refusal costs nothing.
  const { revision } = settler.client.last().self.ship
  for (const [site, reason] of [[[0, 1, 0], 'closed'], [[Math.SQRT1_2, Math.SQRT1_2, 0], 'seam']]) {
    const { status, result } = await plan(settler, site)
    assert.deepEqual([status, result], ['accepted', { kind: 'site-refused', reason, site }])
    assert.equal((await fly(settler, 'landing', site)).status, 'rejected')
  }
  const { client: pilot, shipId } = settler
  assert.deepEqual([pilot.last().self.ship.revision, flight(settler).status], [revision, 'orbit'])

  const direction = [.6, .64, -.48], site = terrain.groundM(direction), chart = ground.chartAt(site), centre = ground.pointOn(chart, site)
  const { result: quote } = await plan(settler, direction)
  assert.deepEqual([quote.kind, quote.site], ['flight-forecast', direction])
  assert.ok(quote.touchdownMps < 5 && quote.reserveJ < quote.freeJ)
  assert.equal((await fly(settler, 'landing', direction)).status, 'accepted')
  // From its start the landing holds the site against others.
  const beside = ground.directionOf(chart, [centre[0] + 20, centre[1]]), length = Math.hypot(...beside)
  assert.equal((await plan(neighbour, beside.map(value => value / length))).result.reason, 'ship')
  assert.equal((await fly(neighbour, 'landing')).status, 'accepted')

  // Both flights go on while Core is down, and the ship stands on exactly the chosen ground.
  await restart(quote.seconds + 60)
  await board(settler)
  assert.equal(flight(settler), undefined)
  assert.deepEqual(positionOf(settler.client, shipId), site)
  const landed = settler.client
  // -23° of latitude is too cold, and radiation acts outside the starting zone.
  assert.deepEqual(landed.last().self.climate, { temperatureC: Math.round(24 - 100 * .48 * .48), radiation: 1, toxicity: 0 })
  assert.equal(landed.last().self.exposure, undefined)

  // The same Scout is now out of the detail range.
  await world.elapse(core, 6)
  await landed.see(() => contacts(landed)[0]?.contact.as === 'unknown')
  assert.deepEqual(contacts(landed).map(({ id }) => id), [parked.id])

  assert.equal((await act(landed, 'stand', shipId + ':cockpit')).status, 'accepted')
  // Only the pilot seat shows what the scanner found.
  await landed.see(({ self }) => !self.scanner)
  assert.deepEqual(contacts(landed), [])
  const walk = async (frameId, [x, y]) => {
    const before = landed.last().tick
    await landed.ask({ kind: 'walk-to', frameId, x, y })
    await landed.see(({ tick, self }) => BigInt(tick) > BigInt(before) + 10n && self.route === 'arrived')
  }
  await walk('ship:' + shipId, [0, 4.4])
  assert.equal((await act(landed, 'open', shipId + ':entry')).status, 'accepted')
  await walk('planet:starter-s000007:' + chart.id, [centre[0] + 4, centre[1] + 9])
  const own = entity(landed, settler.runId)
  assert.equal(own.position.frameId, 'planet:starter-s000007')
  assert.ok(distance(positionOf(landed, settler.runId), terrain.groundM(ground.directionOf(chart, [centre[0] + 4, centre[1] + 9]))) < .01)
  await world.elapse(core, 5)
  await landed.see(({ self }) => self.exposure?.radiation > 4)

  // The way home, to the place that the ship was given first.
  await walk('ship:' + shipId, [0, 4.4])
  assert.equal((await act(landed, 'close', shipId + ':entry')).status, 'accepted')
  await walk('ship:' + shipId, [.9, -3.6])
  assert.equal((await act(landed, 'sit', shipId + ':cockpit')).status, 'accepted')
  await restart((await fly(settler, 'takeoff')).result.seconds)
  await board(settler)
  const { result: back } = await plan(settler, 'home')
  assert.deepEqual([back.kind, back.site], ['flight-forecast', 'home'])
  assert.equal((await fly(settler, 'landing', 'home')).status, 'accepted')
  await restart(back.seconds + 60)
  await board(settler)
  const { state: { starter } } = await world.collection('ship_custody').findOne({ shipId })
  assert.deepEqual(positionOf(settler.client, shipId), starter.landed.position)
  assert.deepEqual(settler.client.last().self.climate, { temperatureC: 24, radiation: 0, toxicity: 0 })
  // Its neighbour landed where it had started, without choosing a site.
  assert.equal(entity(settler.client, neighbour.shipId)?.flight, undefined)
  assert.equal(core.simulation.ready(), true)
})
