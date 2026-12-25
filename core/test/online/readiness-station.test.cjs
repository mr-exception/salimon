const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { gather, machine } = require('./cargo-fixture.cjs')
const { settings } = require('./fixture.cjs')
const { accepted, act, begin, deployment, entity, place, walk: walkOn } = require('./readiness-fixture.cjs')
const { openStarterCatalog } = require('../../dist/world/catalog')

/** After a kill, the next Core waits until the lease of the last one has ended. */
const leaseS = settings.simulation.leaseMs / 1000 + 5

/** Players act only through the public HTTP and gameplay protocol of the compiled Core. Only its clock is moved. */
test('a signed-in player turns and stops the Scout of another one with a stabilizer, which then visits the station, through kills of Core', { timeout: 240_000 }, async t => {
  const world = await deployment(t, { simulation: { ...settings.simulation, tickDebt: 86_400 * 60 },
    clock: { ...settings.clock, maxSampleAgeMs: 30_000, maxUncertaintyMs: 30_000 } }, { advancing: true })
  const { station, world: { resources } } = await openStarterCatalog(), hall = 'station:' + station.id
  let core = await world.start()
  const people = []
  for (const name of ['Helper', 'Guest']) {
    await world.register(name)
    const session = await world.signIn(name), client = await world.join(session)
    people.push({ name, session, client, ...await begin(client) })
  }
  const [helper, guest] = people, inside = ({ shipId }) => 'ship:' + shipId
  const walk = (person, frameId, spot) => walkOn(core, person.client, frameId, spot)
  const flight = ({ client, shipId }, ship = { shipId }) => entity(client, ship.shipId)?.flight
  const door = ({ client }, action, { shipId }) => accepted(client, { kind: 'interact', action, targetId: shipId + ':entry' })
  const pilot = ({ client, shipId }, action) => accepted(client, { kind: 'interact', action, targetId: shipId + ':cockpit' })
  const ship = ({ client }) => client.last().self.ship
  const fly = async (person, program, targetId) => {
    await person.client.see(() => ship(person))
    const result = await accepted(person.client, { kind: 'start-flight', program, shipRevision: ship(person).revision, ...(targetId && { targetId }) })
    await person.client.see(() => ship(person).revision === result.shipRevision)
    return result
  }
  async function kill(downtimeS = leaseS) {
    core = await world.relaunch(core, people, 'SIGKILL', Math.max(leaseS, Math.ceil(downtimeS)))
    for (const { client, runId } of people) {
      const { result } = await client.ask({ kind: 'enter' })
      assert.deepEqual([result.kind, result.runId], ['reconnected', runId])
      await client.see(({ self }) => self)
    }
  }
  async function until(ready, label, stepS = 5) {
    for (let steps = 0; !await ready() && steps < 120; steps++) await core.advance(stepS)
    assert.ok(await ready(), label)
  }
  const reaches = (person, status) => until(() => flight(person)?.status === status, status)
  const contact = async (person, wanted) => {
    const found = () => person.client.last().entities.find(entry => entry.contact && wanted(entry.contact))
    await until(found, 'No contact', 1)
    return found().id
  }

  // The helper mines what a stabilizer takes, makes one and stores it.
  const mine = async (material, count) => {
    const from = place(entity(helper.client, helper.runId))
    const [{ id, tangent_xz_meters: [x, z] }] = resources.outcrops.filter(({ id }) => id.endsWith(':' + material))
      .sort((a, b) => Math.hypot(a.tangent_xz_meters[0] - from[0], a.tangent_xz_meters[1] - from[2]) - Math.hypot(b.tangent_xz_meters[0] - from[0], b.tangent_xz_meters[1] - from[2]))
    await walk(helper, 'planet:starter-s000007', [x + 1.2, z])
    await gather(helper.client, id)
    await until(() => (helper.client.last().self.cargo.items[material] ?? 0) >= count, material, 1)
    await accepted(helper.client, { kind: 'interact', action: 'stop-gathering', targetId: id })
  }
  // The clock may bring some more of the first material, and light biomass still leaves room for the rest.
  await mine('biomass', 2)
  await mine('mineral', 4)
  await walk(helper, inside(helper), [0, 4.8])
  await walk(helper, inside(helper), [1, .9])
  await helper.client.see(() => ship(helper))
  await accepted(helper.client, machine(helper.client, 'start-job', { machine: 'bench', recipeId: 'stabilizer:basic' }))
  await until(() => ship(helper).bench.output, 'No stabilizer')
  await accepted(helper.client, machine(helper.client, 'claim-output', { machine: 'bench', jobId: ship(helper).bench.output.jobId }))
  await walk(helper, inside(helper), [.7, 4.25])
  await helper.client.see(({ self }) => self.storage && self.cargo.gear?.some(({ definitionId }) => definitionId === 'stabilizer:basic'))
  const { cargo, storage: [{ id: containerId, revision: storedRevision }] } = helper.client.last().self
  const gearId = cargo.gear.find(({ definitionId }) => definitionId === 'stabilizer:basic').id
  await accepted(helper.client, { kind: 'move-gear', containerId, direction: 'store', gearId, carriedRevision: cargo.revision, storedRevision })

  // Both fly to orbit. Every flight goes on while Core is dead.
  for (const person of people) {
    await walk(person, inside(person), [0, 4.6])
    await door(person, 'close', person)
    await walk(person, inside(person), [.9, -3.6])
    await pilot(person, 'sit')
  }
  const { seconds } = await fly(guest, 'takeoff')
  await core.advance(120)
  await fly(helper, 'takeoff')
  await core.advance(20)
  await kill(seconds)
  await reaches(helper, 'orbit')
  // The helper meets the guest and sends the stabilizer once, whatever happens to Core.
  for (const person of people) await pilot(person, 'sit')
  const meeting = await fly(helper, 'meeting', await contact(helper, ({ as, velocity }) => as === 'ship' && velocity))
  await kill(meeting.seconds)
  await reaches(helper, 'holding')
  for (const person of people) await pilot(person, 'sit')
  await pilot(guest, 'allow-stabilizers')
  await helper.client.see(() => ship(helper).stabilizers.beside?.allowed)
  // Only what happened since the newest checkpoint may be lost.
  await core.advance(20)
  assert.deepEqual(ship(helper).stabilizers.stored, [{ id: gearId, remaining: '1000/1' }])
  const sending = { kind: 'send-stabilizer', gearId, mount: 'aft-port', shipRevision: ship(helper).revision }, sendId = randomUUID()
  const sent = await accepted(helper.client, sending, sendId)
  await kill()
  assert.deepEqual(await accepted(helper.client, sending, sendId), sent)
  const gear = async () => (await world.db.collection('ship_custody').find({}).toArray()).flatMap(({ shipId, state }) => [
    ...(state.stabilizers ?? []).map(({ gear }) => [shipId, 'hull', gear.id]),
    ...Object.values(state.stores).flatMap(({ equipment }) => equipment?.instances ?? []).map(({ id }) => [shipId, 'store', id])])
  assert.deepEqual(await gear(), [[guest.shipId, 'hull', gearId]])

  // It turns the guest's Scout like the station, through a kill, and then stops it. The turn goes on while nothing works.
  const spin = () => Math.hypot(...flight(helper, guest).spin ?? [0]) * 180 / Math.PI
  const unit = () => ship(helper).stabilizers.beside.hull.find(({ id }) => id === gearId)
  for (const person of people) await pilot(person, 'sit')
  await pilot(helper, 'stabilizers-match')
  await helper.client.see(() => ship(helper).stabilizers.beside.program === 'match')
  await core.advance(12)
  // A slow machine writes its checkpoints late, and a kill before one would undo the start of the program.
  const { tick } = helper.client.last()
  await until(async () => (await world.db.collection('simulation_checkpoint_manifests').find({}, { projection: { tick: 1 } }).toArray())
    .some(saved => BigInt(saved.tick) >= BigInt(tick) - 300n), 'No checkpoint', .1)
  await kill()
  assert.equal(ship(helper)?.stabilizers.beside.program, 'match')
  assert.ok(spin() > .1 && spin() < .9, String(spin()))
  await until(() => !ship(helper).stabilizers.beside.program, 'match')
  assert.ok(Math.abs(spin() - 1) < 1e-3, String(spin()))
  for (const person of people) await pilot(person, 'sit')
  assert.equal((await act(guest.client, 'refuse-stabilizers', guest.shipId + ':cockpit')).status, 'accepted')
  await helper.client.see(() => !ship(helper).stabilizers.beside.allowed)
  assert.equal((await act(helper.client, 'stabilizers-stop', helper.shipId + ':cockpit')).status, 'rejected')
  await pilot(guest, 'allow-stabilizers')
  await helper.client.see(() => ship(helper).stabilizers.beside.allowed)
  await pilot(helper, 'stabilizers-stop')
  await helper.client.see(() => ship(helper).stabilizers.beside.program === 'stop')
  // Short steps, so that the unit is taken off before the next checkpoint holds the stopped hull.
  await until(() => !ship(helper).stabilizers.beside.program, 'stop', 1)
  assert.equal(flight(helper, guest).spin, undefined)
  const { remaining } = unit()
  assert.notEqual(remaining, '1000/1')

  // It comes back once, exactly as worn as it was.
  const taking = { kind: 'take-stabilizer', gearId, shipRevision: ship(helper).revision }, takeId = randomUUID()
  const taken = await accepted(helper.client, taking, takeId)
  await kill()
  assert.deepEqual(await accepted(helper.client, taking, takeId), taken)
  await helper.client.see(() => ship(helper))
  assert.equal(flight(helper, guest).spin, undefined)
  assert.deepEqual([ship(helper).stabilizers.stored, await gear()], [[{ id: gearId, remaining }], [[helper.shipId, 'store', gearId]]])

  // Then the guest goes on to the station.
  await pilot(guest, 'sit')
  const stationId = await contact(guest, ({ as }) => as === 'station')
  const trip = await fly(guest, 'meeting', stationId)
  await core.advance(20)
  const { port } = flight(guest)
  await kill(trip.seconds)
  await reaches(guest, 'holding')
  await pilot(guest, 'sit')
  const begun = BigInt(guest.client.last().tick), docking = await fly(guest, 'docking')
  await core.advance(30)
  await kill()
  // The way around to the port depends on how the station stands, so a short one is already over.
  const flownS = Number(BigInt(guest.client.last().tick) - begun) / 60
  assert.deepEqual([flight(guest).status, flight(guest).port], [flownS < docking.seconds ? 'docking' : 'docked', port])
  await reaches(guest, 'docked')
  assert.ok(Math.abs(Math.hypot(...flight(guest).spin) * 180 / Math.PI - 1) < 1e-9)

  // The guest walks into the hall, and a kill leaves everything in place.
  await walk(guest, inside(guest), [0, 4.8])
  await door(guest, 'open', guest)
  await walk(guest, hall, [0, 0])
  await core.advance(30)
  await kill()
  assert.equal(entity(guest.client, guest.runId).position.frameId, hall)
  assert.deepEqual(place(entity(guest.client, guest.runId)).map(value => Math.abs(value) < .01), [true, true, true])
  await walk(guest, inside(guest), [0, 4.8])
  await door(guest, 'close', guest)
  await walk(guest, inside(guest), [.9, -3.6])
  await pilot(guest, 'sit')
  const parting = await fly(guest, 'undocking')
  await core.advance(10)
  await kill(parting.seconds)
  await reaches(guest, 'holding')
  assert.equal(flight(guest).spin, undefined)
})
