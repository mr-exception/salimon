const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { gather, move, run } = require('./cargo-fixture.cjs')
const { editEntries, settings, until } = require('./fixture.cjs')
const { accepted, act, begin, deployment, entity, place, walk: walkOn } = require('./readiness-fixture.cjs')
const { openStarterCatalog } = require('../../dist/world/catalog')

const dayS = 86_400
/** After a kill, the next Core waits until the lease of the last one has ended. */
const leaseS = settings.simulation.leaseMs / 1000 + 5
const away = (a, b) => Math.hypot(...a.map((value, axis) => value - b[axis]))

/** Players act only through the public HTTP and gameplay protocol of the compiled Core. Only its clock is moved,
 * and one ship is dropped out of its orbit, because no program of a sound ship ends in a crash. */
test('two signed-in players dock in orbit, visit each other and salvage a wreck, through kills of Core', { timeout: 240_000 }, async t => {
  const world = await deployment(t, { simulation: { ...settings.simulation, tickDebt: 8 * dayS * 60 },
    clock: { ...settings.clock, maxSampleAgeMs: 30_000, maxUncertaintyMs: 30_000 } }, { advancing: true })
  let core = await world.start()
  const walk = (person, frameId, spot) => walkOn(core, person.client, frameId, spot)
  const people = []
  for (const name of ['Host', 'Visitor']) {
    await world.register(name)
    const session = await world.signIn(name), client = await world.join(session)
    people.push({ name, session, client, ...await begin(client) })
  }
  const [host, visitor] = people
  const flight = ({ client, shipId }) => entity(client, shipId)?.flight
  const door = ({ client }, ship, action) => act(client, action, ship.shipId + ':entry')
  const sit = ({ client, shipId }) => accepted(client, { kind: 'interact', action: 'sit', targetId: shipId + ':cockpit' })
  const fly = async (person, program, targetId) => {
    await person.client.see(({ self }) => self.ship)
    const result = await accepted(person.client, { kind: 'start-flight', program, shipRevision: person.client.last().self.ship.revision, ...(targetId && { targetId }) })
    await person.client.see(({ self }) => self.ship.revision === result.shipRevision)
    return result
  }
  async function restart(signal, downtimeS, { edit, back = people } = {}) {
    core = await world.relaunch(core, people, signal, downtimeS, edit)
    for (const { client, runId } of back) {
      const { result } = await client.ask({ kind: 'enter' })
      assert.deepEqual([result.kind, result.runId], ['reconnected', runId])
      await client.see(({ self }) => self)
    }
  }
  /** Whether this person's ship gets there within some minutes. */
  async function reaches(person, status) {
    for (let waited = 0; flight(person)?.status !== status && waited < 600; waited += 5) await core.advance(5)
    assert.equal(flight(person)?.status, status)
  }

  // The host mines, stores a part and keeps the rest.
  const { world: { resources } } = await openStarterCatalog()
  const from = place(entity(host.client, host.runId))
  const { id: outcropId, tangent_xz_meters: [x, z] } = resources.outcrops.filter(({ id }) => id.endsWith(':mineral'))
    .sort((a, b) => Math.hypot(a.tangent_xz_meters[0] - from[0], a.tangent_xz_meters[1] - from[2]) - Math.hypot(b.tangent_xz_meters[0] - from[0], b.tangent_xz_meters[1] - from[2]))[0]
  await walk(host, 'planet:starter-s000007', [x + 1.2, z])
  await gather(host.client, outcropId)
  await host.client.see(({ self }) => self.cargo.items.mineral >= 3)
  assert.equal((await act(host.client, 'stop-gathering', outcropId)).status, 'accepted')
  await walk(host, 'ship:' + host.shipId, [.7, 4.25])
  await host.client.see(({ self }) => self.storage && self.ship)
  const mined = host.client.last().self.cargo.items.mineral
  await accepted(host.client, move(host.client, 'store', 1))

  // Both fly to orbit, and the visitor meets the host there. Every flight goes on while Core is dead.
  for (const person of people) {
    await walk(person, 'ship:' + person.shipId, [0, 4.6])
    assert.equal((await door(person, person, 'close')).status, 'accepted')
    await walk(person, 'ship:' + person.shipId, [.9, -3.6])
    await sit(person)
  }
  const { seconds } = await fly(host, 'takeoff')
  await core.advance(120)
  await fly(visitor, 'takeoff')
  await core.advance(20)
  await restart('SIGKILL', Math.ceil(seconds))
  await reaches(visitor, 'orbit')
  for (const person of people) await sit(person)
  await core.advance(10)
  const found = () => visitor.client.last().entities.find(({ contact }) => contact?.as === 'ship' && contact.velocity)
  await visitor.client.see(found)
  const meeting = await fly(visitor, 'meeting', found().id)
  await core.advance(20)
  await restart('SIGKILL', Math.ceil(meeting.seconds))
  await reaches(visitor, 'holding')

  // Docking needs the host's consent, which a kill does not forget.
  for (const person of people) await sit(person)
  await visitor.client.see(({ self }) => self.ship)
  assert.deepEqual((await visitor.client.ask({ kind: 'forecast-flight', program: 'docking' })).result, { kind: 'meeting-refused', reason: 'not-allowed' })
  assert.equal((await act(host.client, 'allow-docking', host.shipId + ':cockpit')).status, 'accepted')
  const starting = { kind: 'start-flight', program: 'docking', shipRevision: visitor.client.last().self.ship.revision }, startId = randomUUID()
  const docking = await accepted(visitor.client, starting, startId)
  await core.advance(20)
  await restart('SIGKILL', leaseS)
  assert.equal(flight(visitor).status, 'docking')
  // A repeated request reports the first outcome and changes nothing.
  assert.deepEqual(await accepted(visitor.client, starting, startId), docking)
  await reaches(visitor, 'docked')
  assert.deepEqual([flight(visitor).dockedTo, flight(host).status], [host.shipId, 'docked'])

  // The visitor walks across, and a kill leaves everyone where they are.
  await walk(visitor, 'ship:' + visitor.shipId, [0, 4.8])
  assert.equal((await door(visitor, visitor, 'open')).status, 'accepted')
  assert.equal((await door(visitor, host, 'open')).status, 'accepted')
  await walk(visitor, 'ship:' + host.shipId, [0, 1])
  await core.advance(30)
  await restart('SIGKILL', leaseS)
  assert.equal(entity(visitor.client, visitor.runId).position.frameId, 'ship:' + host.shipId)
  assert.equal(entity(host.client, host.shipId).door, 'open')
  await walk(visitor, 'ship:' + visitor.shipId, [0, 4.8])
  assert.equal((await door(visitor, host, 'close')).status, 'accepted')
  assert.equal((await door(visitor, visitor, 'close')).status, 'accepted')
  await sit(host)
  const parting = await fly(host, 'undocking')
  await core.advance(10)
  await restart('SIGKILL', Math.max(leaseS, Math.ceil(parting.seconds)))
  await reaches(host, 'holding')
  await visitor.client.see(() => flight(visitor)?.status === 'orbit')

  // The visitor lands. Then the host's ship falls beside its Scout, and everything aboard is in the wreck.
  await walk(visitor, 'ship:' + visitor.shipId, [.9, -3.6])
  await sit(visitor)
  const landing = await fly(visitor, 'landing')
  await restart('SIGTERM', Math.ceil(landing.seconds) + 60)
  assert.equal(flight(visitor), undefined)
  const site = place(entity(visitor.client, visitor.shipId))
  await restart('SIGTERM', 0, { edit: editEntries('ships', ships => {
    const { flight } = ships.find(({ shipId }) => shipId === host.shipId)
    delete flight.program
    const down = [site[0] + 12, site[1], site[2]], height = Math.hypot(...down)
    Object.assign(flight.motion, { positionM: down.map(value => value * (height + 500) / height), velocityMps: [0, 0, 0] })
  }) })
  await core.advance(30)
  const wreck = await until(() => visitor.client.last().entities.find(({ wreck }) => wreck), 'No wreck')
  assert.ok(away(place(wreck), site) < 20)

  // The visitor boards it. Whoever asks twice gets the mineral once, whatever happens to Core.
  await walk(visitor, 'ship:' + visitor.shipId, [0, 4.6])
  assert.equal((await door(visitor, visitor, 'open')).status, 'accepted')
  await walk(visitor, 'wreck:' + wreck.id, [.6, 3.2])
  await visitor.client.see(({ self }) => self.loot)
  // Only movement since the newest checkpoint may be lost.
  await core.advance(30)
  const holding = () => visitor.client.last().self.loot.find(({ items }) => items.mineral)
  const first = holding(), taking = randomUUID()
  const take = { kind: 'take-loot', lootId: first.id, lootRevision: first.revision, itemId: 'mineral', count: 1, carriedRevision: visitor.client.last().self.cargo.revision }
  await accepted(visitor.client, take, taking)
  await restart('SIGKILL', leaseS, { back: [visitor] })
  await accepted(visitor.client, take, taking)
  assert.equal(entity(visitor.client, visitor.runId).position.frameId, 'wreck:' + wreck.id)
  await visitor.client.see(({ self }) => self.cargo?.items.mineral === 1)
  const total = async () => {
    const lying = await world.db.collection('character_loot_outcomes').find({ 'frame.supportId': wreck.id }).toArray()
    return lying.reduce((sum, { recovery, items }) => sum + ((recovery?.remaining?.items ?? items).mineral ?? 0), 0) +
      ((await run(world, visitor.runId)).carried.inventory.items.mineral ?? 0)
  }
  assert.equal(await total(), mined)

  // Nobody comes back for a week, and the wreck is gone with the rest of what was in it.
  core = await world.relaunch(core, [], 'SIGKILL', 7 * dayS + 60)
  const ended = () => world.db.collection('wreck_custody').findOne({ _id: wreck.id, expiry: { $exists: true } })
  await until(ended, 'The wreck did not expire')
  visitor.client = await world.join(await world.signIn(visitor.name))
  await visitor.client.ask({ kind: 'enter' })
  await visitor.client.see(({ self }) => self)
  assert.ok(!visitor.client.last().entities.some(({ wreck }) => wreck))
})
