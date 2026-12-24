const assert = require('node:assert/strict')
const { test } = require('node:test')
const { WHOLE_ITEM_CATALOG } = require('../../dist/crafting/catalog')
const { gather, machine, move, removed, run } = require('./cargo-fixture.cjs')
const { settings } = require('./fixture.cjs')
const { act, begin, deployment, entity, place } = require('./readiness-fixture.cjs')
const { openStarterCatalog } = require('../../dist/world/catalog')

const ground = 'planet:starter-s000007'
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2])

/** Players act only through the public HTTP and gameplay protocol of the compiled Core. Only its clock is moved. */
test('two signed-in players share one world through mining, crafting, flight, crashes and sleep', { timeout: 170_000 }, async t => {
  // The landing alone takes about 90 minutes of downtime. Moving the clock widens its measured uncertainty.
  const world = await deployment(t, { simulation: { ...settings.simulation, tickDebt: 2 * 3600 * 60 },
    clock: { ...settings.clock, maxSampleAgeMs: 30_000, maxUncertaintyMs: 30_000 } }, { advancing: true })
  let core = await world.start()

  async function walk(client, frameId, [x, y]) {
    const { status, sequence } = await client.ask({ kind: 'walk-to', frameId, x, y })
    assert.equal(status, 'accepted')
    const ended = () => client.last().self.lastProcessedInputSequence === sequence && ['arrived', 'failed'].includes(client.last().self.route)
    while (!ended()) await core.advance(2)
    assert.equal(client.last().self.route, 'arrived')
  }
  const accepted = async (client, intent, operationId) => {
    const answer = await client.ask(intent, operationId)
    assert.equal(answer.status, 'accepted', JSON.stringify([intent, answer]))
    return answer.result
  }

  // Sites are assigned per account, so take players until two of them can walk to each other.
  const people = []
  let pair
  while (!pair) {
    const name = 'Player' + people.length
    await world.register(name)
    const session = await world.signIn(name)
    assert.equal((await (await session.call('GET', 'auth/me')).json()).gameplayAccess, true)
    const client = await world.join(session)
    const newcomer = { session, client, ...await begin(client) }
    newcomer.start = place(entity(client, newcomer.runId))
    newcomer.scout = place(entity(client, newcomer.shipId))
    const near = people.find(({ scout }) => flat(scout, newcomer.start) < 40)
    people.push(newcomer)
    if (near) pair = [near, newcomer]
  }
  const [pilot, guest] = pair
  const { shipId } = pilot
  const { world: { resources } } = await openStarterCatalog()
  const outcrop = resources.outcrops.filter(({ id }) => id.endsWith(':mineral'))
    .map(({ id, tangent_xz_meters: [x, z] }) => ({ id, at: [x, 0, z] })).sort((a, b) => flat(a.at, pilot.start) - flat(b.at, pilot.start))[0]

  // Each player sees the other walk.
  const before = place(entity(guest.client, pilot.runId))
  await walk(pilot.client, ground, [outcrop.at[0] + 1.2, outcrop.at[2]])
  await guest.client.see(() => flat(place(entity(guest.client, pilot.runId)), before) > 1)
  assert.deepEqual(place(entity(guest.client, pilot.runId)), place(entity(pilot.client, pilot.runId)))

  // Mine, craft from it aboard and keep the rest.
  await gather(pilot.client, outcrop.id)
  await pilot.client.see(({ self }) => self.cargo.items.mineral >= 3)
  assert.equal((await act(pilot.client, 'stop-gathering', outcrop.id)).status, 'accepted')
  const mined = async () => (await removed(world, outcrop.id)) / WHOLE_ITEM_CATALOG.mineral.gramsPerItem
  const total = await mined()
  await walk(pilot.client, 'ship:' + shipId, [.7, 4.25])
  await pilot.client.see(({ self }) => self.storage && self.ship)
  assert.equal(pilot.client.last().self.cargo.items.mineral, total)
  await accepted(pilot.client, move(pilot.client, 'store', 1))
  await pilot.client.see(({ self }) => self.ship.stock.mineral === 1)
  await walk(pilot.client, 'ship:' + shipId, [-.6, 3.9])
  await accepted(pilot.client, machine(pilot.client, 'start-job', { machine: 'fabricator', recipeId: 'field-marker-kit:v1' }))
  await core.advance(21)
  await pilot.client.see(({ self }) => self.ship.fabricator.output)
  const { jobId } = pilot.client.last().self.ship.fabricator.output
  await accepted(pilot.client, machine(pilot.client, 'claim-output', { machine: 'fabricator', jobId }))
  await pilot.client.see(({ self }) => self.cargo.items['field-marker-kit:v1'] === 1)

  // Both board, and the pilot flies them to orbit. Core is killed on the way up and flies on through the outage.
  await walk(pilot.client, 'ship:' + shipId, [.9, -3.6])
  await walk(guest.client, 'ship:' + shipId, [0, 4.6])
  assert.equal((await act(guest.client, 'close', shipId + ':entry')).status, 'accepted')
  assert.equal((await act(pilot.client, 'sit', shipId + ':cockpit')).status, 'accepted')
  const fly = program => accepted(pilot.client, { kind: 'start-flight', program, shipRevision: pilot.client.last().self.ship.revision })
  const flight = client => entity(client, shipId)?.flight?.status
  const takeoff = await fly('takeoff')
  await core.advance(30)
  await guest.client.see(() => flight(guest.client) === 'takeoff')
  // Continuous progress may be lost back to the newest checkpoint, and outcomes may not.
  const load = structuredClone(pilot.client.last().self.cargo)
  async function restart(signal, downtimeS) {
    const { child, exited } = core
    child.kill(signal)
    await exited
    await Promise.all(people.map(person => person.client.closed))
    world.skip(downtimeS)
    if (signal === 'SIGKILL') {
      await world.endAbandonedTransactions()
      // MongoDB's clock did not move, so its lease has to age by the same downtime.
      const { matchedCount } = await world.db.collection('simulation_metadata').updateOne(
        { _id: 'universe', expiresAt: { $lt: new Date(Date.now() + downtimeS * 1000) } }, { $set: { expiresAt: new Date(0) } })
      assert.equal(matchedCount, 1)
    }
    core = await world.start()
    // The browser session outlives Core.
    for (const person of people) person.client = await world.join(person.session)
    for (const person of people) {
      const { result } = await person.client.ask({ kind: 'enter' })
      assert.equal(result.kind, 'reconnected')
      assert.equal(result.runId, person.runId)
    }
    for (const { client } of pair) await client.see(({ self }) => self)
    await pilot.client.see(({ self }) => self.ship)
  }
  await restart('SIGKILL', Math.ceil(takeoff.seconds))
  assert.equal(flight(pilot.client), 'orbit')
  await guest.client.see(() => flight(guest.client) === 'orbit')
  assert.deepEqual(pilot.client.last().self.cargo, load)
  assert.equal((await act(pilot.client, 'sit', shipId + ':cockpit')).status, 'accepted')
  const landing = await fly('landing')
  await restart('SIGTERM', Math.floor(landing.seconds) - 30)
  assert.equal(flight(pilot.client), 'landing')
  while (flight(pilot.client)) await core.advance(5)
  assert.deepEqual(place(entity(pilot.client, shipId)), pilot.scout)

  // A lost connection resumes in place. A sleeper returns to its pod with its load.
  guest.client.ws.terminate()
  await guest.client.closed
  guest.client = await world.join(guest.session)
  assert.equal((await guest.client.ask({ kind: 'enter' })).result.kind, 'reconnected')
  await walk(pilot.client, 'ship:' + shipId, [-1.2, .5])
  assert.equal((await act(pilot.client, 'enter-pod', pilot.podId)).result.kind, 'in-pod')
  const { confirmationId } = await accepted(pilot.client, { kind: 'prepare-logout' })
  assert.equal((await accepted(pilot.client, { kind: 'confirm-logout', confirmationId })).kind, 'safe-logout')
  await guest.client.see(() => !entity(guest.client, pilot.runId))
  assert.equal((await pilot.session.call('POST', 'auth/logout')).status, 204)
  await pilot.client.closed
  pilot.session = await world.signIn('Player' + people.indexOf(pilot))
  pilot.client = await world.join(pilot.session)
  const woken = (await pilot.client.ask({ kind: 'enter' })).result
  assert.deepEqual([woken.kind, woken.runId, woken.podId], ['admitted', pilot.runId, pilot.podId])
  await guest.client.see(() => entity(guest.client, pilot.runId)?.posture === 'in-pod')
  await pilot.client.see(({ self }) => self?.cargo)
  assert.deepEqual(pilot.client.last().self.cargo, load)

  // Leaving the world anywhere else drops the load, and the guest picks it up.
  await walk(pilot.client, 'ship:' + shipId, [-1.2, .5])
  await walk(guest.client, 'ship:' + shipId, [-.6, 1.5])
  const { lootId } = (await pilot.client.ask({ kind: 'leave' })).result
  await guest.client.see(({ self }) => self.loot?.[0].id === 'loot:' + lootId)
  assert.deepEqual(guest.client.last().self.loot[0].items, load.items)
  for (const [itemId, count] of Object.entries(load.items)) {
    const { cargo, loot: [{ id, revision }] } = guest.client.last().self
    await accepted(guest.client, { kind: 'take-loot', lootId: id, lootRevision: revision, itemId, count, carriedRevision: cargo.revision })
    await guest.client.see(({ self }) => self.cargo.items[itemId] === count)
  }

  // Every mined item is in the guest's load, the hold or the finished kit.
  const { carried } = await run(world, guest.runId)
  const { state } = await world.db.collection('ship_custody').findOne({ shipId })
  const held = (carried.inventory.items.mineral ?? 0) + (state.stores['cargo:' + shipId].items.mineral ?? 0)
  assert.equal(await mined(), total)
  assert.equal(held + 1, total)
})
