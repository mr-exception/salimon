const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { approvedWorlds } = require('../../dist/world/catalog')
const { addPlanets } = require('../../dist/world/planet-migration')
const { run } = require('./cargo-fixture.cjs')
const { notInOrbit, settings, transport } = require('./fixture.cjs')
const { accepted, act, begin, deployment, entity, place, walk } = require('./readiness-fixture.cjs')

const regions = approvedWorlds.bundles.map(({ regionId }) => regionId), [home] = regions
const revisionOf = new Map(approvedWorlds.bundles.map(({ regionId, world }) => [regionId, world.revision]))
/** One player of each planet flies, and two exchange a pod, so each planet needs some. */
const needed = 20, each = 2

/** Players act only through the public HTTP and gameplay protocol of the compiled Core. Only its clock is moved. */
test('a universe with one planet grows to four, and its players fly and move between them through kills of Core', { timeout: 240_000 }, async t => {
  const overrides = { transport: { ...transport, connections: 70, pendingHandshakes: 32 },
    // The slowest landing takes 1 h 44 min. Moving the clock widens its measured uncertainty.
    simulation: { ...settings.simulation, tickDebt: 3 * 3600 * 60, queuedCommands: 128, pendingEffects: 64 }, clock: { ...settings.clock, maxSampleAgeMs: 30_000, maxUncertaintyMs: 30_000 } }
  const world = await deployment(t, overrides, { advancing: true })
  let core = await world.start()
  const people = []
  async function arrive(name) {
    await world.register(name)
    const session = await world.signIn(name), client = await world.join(session)
    const person = { name, session, client, ...await begin(client) }
    person.regionId = (await run(world, person.runId)).frame.regionId
    people.push(person)
    return person
  }
  const see = ({ client, runId }) => client.see(({ self }) => self?.characterId === runId && self.cargo)
  async function relaunch(signal, downtimeS) {
    core = await world.relaunch(core, people, signal, downtimeS)
    for (const { client, runId } of people) assert.equal((await client.ask({ kind: 'enter' })).result.runId, runId)
    for (const person of people) await see(person)
    for (const regionId of regions) assert.ok(core.output().includes(`"event":"core.region_recovered","regionId":"${regionId}"`), regionId)
  }

  // Somebody already plays on the only planet. Core stops, the database gets the others, and Core opens them.
  const settler = await arrive('Settler')
  assert.equal(settler.regionId, home)
  const before = { run: await run(world, settler.runId), ship: await world.db.collection('ship_custody').findOne({ shipId: settler.shipId }) }
  core.child.kill('SIGTERM')
  await core.exited
  assert.equal(await addPlanets(world.db), 'migrated')
  overrides.simulation.regions = regions.length
  overrides.startingRegions = regions
  core = await world.start()
  settler.client = await world.join(settler.session)
  assert.equal((await settler.client.ask({ kind: 'enter' })).result.runId, settler.runId)
  await see(settler)
  const after = await run(world, settler.runId)
  assert.deepEqual([after.frame, after.carried.inventory], [before.run.frame, before.run.carried.inventory])
  assert.deepEqual((await world.db.collection('ship_custody').findOne({ shipId: settler.shipId })).state.stores, before.ship.state.stores)

  // More runs begin than one planet has sites, some of them at the same time.
  const of = regionId => people.filter(person => person.regionId === regionId)
  while (people.length < needed || regions.some(regionId => of(regionId).length < each)) {
    await Promise.all(Array.from({ length: 4 }, (_, index) => arrive('Player' + (people.length + index))))
  }
  const ships = await world.db.collection('ship_custody').find({ shipId: { $in: people.map(({ shipId }) => shipId) } }).toArray()
  assert.equal(new Set(ships.map(({ regionId, state }) => regionId + ' ' + state.starter.siteId)).size, people.length)
  t.diagnostic(`${people.length} runs: ${regions.map(regionId => regionId + ' ' + of(regionId).length).join(', ')}`)

  // Everybody gets the own planet and nobody of another one.
  for (const { client, regionId } of people) {
    const { catalogRevision, entities } = client.last()
    assert.equal(catalogRevision, revisionOf.get(regionId))
    const seen = entities.filter(({ kind }) => kind === 'character').map(({ id }) => id)
    assert.ok(seen.every(id => of(regionId).some(({ runId }) => runId === id)))
  }

  // One pilot of each planet takes off. Core is killed on the way up, and each planet flies on through the outage.
  const pilots = regions.map(regionId => of(regionId).find(person => person !== settler))
  const flight = ({ client, shipId }) => entity(client, shipId)?.flight?.status
  const fly = ({ client }, program) => accepted(client, { kind: 'start-flight', program, shipRevision: client.last().self.ship.revision })
  const sit = ({ client, shipId }) => accepted(client, { kind: 'interact', action: 'sit', targetId: shipId + ':cockpit' })
  for (const pilot of pilots) {
    pilot.landed = place(entity(pilot.client, pilot.shipId))
    await walk(core, pilot.client, 'ship:' + pilot.shipId, [0, 4.6])
    assert.equal((await act(pilot.client, 'close', pilot.shipId + ':entry')).status, 'accepted')
    await walk(core, pilot.client, 'ship:' + pilot.shipId, [.9, -3.6])
    await sit(pilot)
    await pilot.client.see(({ self }) => self.ship)
  }
  const takeoffs = await Promise.all(pilots.map(pilot => fly(pilot, 'takeoff')))
  await core.advance(30)
  for (const pilot of pilots) await pilot.client.see(() => flight(pilot) === 'takeoff')
  await relaunch('SIGKILL', Math.ceil(Math.max(...takeoffs.map(({ seconds }) => seconds))))
  for (const pilot of pilots) assert.equal(flight(pilot), 'orbit', pilot.regionId)
  for (const pilot of pilots) {
    await sit(pilot)
    // The scanner finds the own planet, and no other one that runs beside it.
    const { bodyId } = approvedWorlds.bundles.find(({ regionId }) => regionId === pilot.regionId), others = approvedWorlds.bundles.filter(other => other.bodyId !== bodyId)
    await pilot.client.see(({ self }) => self.scanner?.powered && self.scanner.bodies.includes(bodyId))
    assert.ok(!others.some(other => pilot.client.last().self.scanner.bodies.includes(other.bodyId)))
  }
  const landings = await Promise.all(pilots.map(pilot => fly(pilot, 'landing')))

  // A traveler agrees to move into a pod on another planet, and Core is killed while it decides.
  const [host, guest] = regions.slice(1, 3).map(regionId => of(regionId).find(person => !pilots.includes(person)))
  await walk(core, host.client, 'ship:' + host.shipId, [-1.2, .5])
  const { code } = (await guest.client.ask({ kind: 'issue-transfer-code' })).result
  const { request: { proposalId } } = await accepted(host.client, { kind: 'submit-transfer', podId: host.podId, code })
  await guest.client.see(({ self }) => self.transferRequest?.proposalId === proposalId)
  await accepted(guest.client, { kind: 'review-transfer', proposalId, decision: 'read' })
  await accepted(guest.client, { kind: 'review-transfer', proposalId, decision: 'approve' })
  const holder = async podId => (await world.db.collection('spawn_bindings').find({ podId, active: true }).toArray()).map(({ runId }) => runId)
  const moved = async () => {
    const { frame } = await run(world, guest.runId), pods = [await holder(host.podId), await holder(guest.podId)]
    // The character, its pod and what it dropped are always of one decision.
    const there = frame.regionId === host.regionId, dropped = await world.db.collection('character_loot_outcomes').countDocuments({ ...notInOrbit, runId: guest.runId })
    assert.deepEqual([frame.regionId, pods[0].includes(guest.runId), pods[1].includes(guest.runId), dropped], [there ? host.regionId : guest.regionId, there, !there, there ? 1 : 0])
    return there
  }
  const operationId = randomUUID()
  guest.client.ask({ kind: 'commit-transfer', proposalId }, operationId).catch(() => {})
  await relaunch('SIGKILL', Math.ceil(Math.max(...landings.map(({ seconds }) => seconds))) + 60)
  const early = await moved()
  t.diagnostic(`killed ${early ? 'after' : 'before'} the move`)
  for (const pilot of pilots) {
    assert.equal(flight(pilot), undefined, pilot.regionId)
    assert.deepEqual(place(entity(pilot.client, pilot.shipId)), pilot.landed)
  }

  // Asking again moves the traveler once, whatever the kill left behind. An offer that ran out meanwhile is made again.
  if (!early) {
    const again = (await guest.client.ask({ kind: 'issue-transfer-code' })).result.code
    const { request } = await accepted(host.client, { kind: 'submit-transfer', podId: host.podId, code: again })
    await guest.client.see(({ self }) => self.transferRequest?.proposalId === request.proposalId)
    await accepted(guest.client, { kind: 'review-transfer', proposalId: request.proposalId, decision: 'read' })
    await accepted(guest.client, { kind: 'review-transfer', proposalId: request.proposalId, decision: 'approve' })
    assert.equal((await accepted(guest.client, { kind: 'commit-transfer', proposalId: request.proposalId })).kind, 'transferred')
  }
  assert.ok(await moved())
  await guest.client.see(({ catalogRevision, self }) => catalogRevision === revisionOf.get(host.regionId) && self?.characterId === guest.runId)
  await relaunch('SIGKILL', 100)
  assert.ok(await moved())
  assert.equal(guest.client.last().catalogRevision, revisionOf.get(host.regionId))
  await host.client.see(() => entity(host.client, guest.runId))
  const recovered = core.output().split('\n').filter(line => line.includes('core.region_recovered')).map(line => JSON.parse(line).reconciliationMs)
  t.diagnostic(`recovery of the regions: ${recovered.join(', ')} ms`)
})
