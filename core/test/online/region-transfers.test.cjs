const assert = require('node:assert/strict')
const { test } = require('node:test')
const { inviteeRegion } = require('../../dist/characters/transfer-invitation')
const { openJointTurns } = require('../../dist/online/joint')
const { shipKey } = require('../../dist/ship/ship-custody')
const { fixtureWorlds } = require('../world/fixture-worlds.cjs')
const { act, atMachine, machine, newCharacter, prepare, run, walkRoute } = require('./cargo-fixture.cjs')
const { notInOrbit, online, until, wholeZone } = require('./fixture.cjs')

const options = { timeout: 180_000 }
const [home, bare, other] = ['starter-s000007', 'starter-s000006-p00', 'starter-s000007-p01']
const besidePod = shipId => ({ kind: 'ship-local', supportId: shipId, position: [-1.2, 0, .5] })

/** People who begin on planets of their own, and the steps of a pod offer between them. */
async function planets(t, people) {
  const starts = [home], worlds = fixtureWorlds(t)
  const world = await online(t, { visibility: wholeZone, world: { worlds, startingRegions: starts } })
  let core = await world.start()
  const persons = []
  for (const [name, regionId] of Object.entries(people)) {
    const account = await world.account(name)
    starts[0] = regionId
    persons.push({ ...await newCharacter(core, account), regionId })
  }
  const enter = async person => {
    person.client = await core.connect(await person.account.login())
    assert.equal((await person.client.ask({ kind: 'enter' })).status, 'accepted')
    await person.client.see(({ self }) => self?.characterId === person.runId && self.cargo)
  }
  const steps = (host, guest) => {
    const issue = async () => { guest.code = (await guest.client.ask({ kind: 'issue-transfer-code' })).result.code }
    const review = (proposalId, decision) => guest.client.ask({ kind: 'review-transfer', proposalId, decision })
    const submit = async () => (await host.client.ask({ kind: 'submit-transfer', podId: host.podId, code: guest.code })).result
    async function offer() {
      const { kind, request } = await submit()
      assert.equal(kind, 'pending')
      const { proposalId } = request
      await guest.client.see(({ self }) => self?.transferRequest?.proposalId === proposalId)
      await host.client.see(({ self }) => self?.podOffer?.proposalId === proposalId)
      const { result } = await review(proposalId, 'read')
      assert.deepEqual([result.kind, result.hostName], ['prompt', host.name])
      assert.equal((await review(proposalId, 'approve')).result.kind, 'approved')
      return { proposalId, confirm: host.client.last().self.podOffer.confirm }
    }
    const move = (proposalId, operationId) => guest.client.ask({ kind: 'commit-transfer', proposalId }, operationId)
    /** Nobody asked, and yet neither side sees the offer any more. Nothing came of it, and the code still works. */
    async function ended(proposalId) {
      for (const { client } of [host, guest]) await client.see(({ self }) => self && !self.transferRequest && !self.podOffer)
      assert.equal((await move(proposalId)).status, 'rejected')
      await until(async () => !(await world.collection('transfer_invitations').findOne({ _id: guest.runId })).proposal)
      assert.equal((await run(world, guest.runId)).frame.regionId, guest.regionId)
      assert.equal(core.simulation.ready(), true)
    }
    return { issue, review, submit, offer, move, ended }
  }
  const names = Object.keys(people)
  persons.forEach((person, index) => { person.name = names[index] })
  return { ...world, worlds, people: persons, enter, steps, core: () => core,
    async start() { core = await world.start() },
    async restart() { assert.equal(await core.close(), undefined); core = await world.start() },
    /** Another owner takes the database, as after a crash. Nothing of this Core becomes durable from now on. */
    async usurp() {
      await world.collection('simulation_metadata').updateOne({ _id: 'universe' }, { $inc: { fence: 1 }, $set: { owner: null, expiresAt: new Date(0) } })
    },
    holder: async podId => (await world.collection('spawn_bindings').findOne({ podId, active: true }))?.runId,
    revisionOf: regionId => worlds.registry.bundles.find(bundle => bundle.regionId === regionId).world.revision }
}
const avatarsOf = client => client.last().entities.filter(({ kind }) => kind === 'character').map(({ id }) => id).sort()

test('a transfer takes a character to another planet and back, and its ship keeps working where it stands', options, async t => {
  const world = await planets(t, { Host: bare, Guest: home, Neighbour: home })
  const [host, guest, neighbour] = world.people
  await prepare(world, host, besidePod(host.shipId))
  await prepare(world, neighbour, besidePod(neighbour.shipId))
  await prepare(world, guest, atMachine(guest.shipId, 'fabricator'), { mineral: 2, biomass: 1 })
  for (const person of world.people) await world.enter(person)
  await guest.client.see(({ self }) => self.ship)
  // The ship of the guest has work to do.
  assert.equal((await guest.client.ask(machine(guest.client, 'start-job', { machine: 'fabricator', recipeId: 'field-marker-kit:v1' }))).status, 'accepted')
  const fabricator = () => world.core().simulation.observe().ship(guest.shipId).machines.fabricator
  const there = world.steps(host, guest)
  await there.issue()
  assert.equal(await inviteeRegion(world.db, world.transferKey, guest.code, new Date()), home)
  const { proposalId } = await there.offer()
  const before = { run: await run(world, guest.runId), ship: await world.collection('ship_custody').findOne({ shipId: guest.shipId }), seen: guest.client.last() }
  const moved = await there.move(proposalId, 'away')
  assert.equal(moved.result.kind, 'transferred')

  // Everything the guest carried lies where it left from, once. Its ship, its condition and its notes are as before.
  await guest.client.see(({ catalogRevision, self }) => catalogRevision === world.revisionOf(bare) && self?.characterId === guest.runId && self.cargo)
  assert.deepEqual(avatarsOf(guest.client), [guest.runId, host.runId].sort())
  const { self } = guest.client.last()
  assert.deepEqual(self.cargo.items, {})
  assert.equal(self.podId, host.podId)
  assert.ok(self.notebook)
  assert.ok(self.vitals.hunger <= before.seen.self.vitals.hunger && self.vitals.hunger > before.seen.self.vitals.hunger - .01)
  await neighbour.client.see(({ entities }) => !entities.some(({ id }) => id === guest.runId) && entities.some(({ loot }) => loot))
  const after = await run(world, guest.runId)
  assert.deepEqual([after.frame.regionId, after.frame.supportId, after.carried.regionId, after.ownedShipId], [bare, host.shipId, bare, guest.shipId])
  const loot = await world.collection('character_loot_outcomes').find(notInOrbit).toArray()
  assert.deepEqual(loot.map(({ runId, frame }) => [runId, frame.regionId, frame.supportId]), [[guest.runId, home, guest.shipId]])
  const ship = await world.collection('ship_custody').findOne({ shipId: guest.shipId })
  assert.deepEqual([ship.regionId, ship._id], [home, shipKey(home, guest.shipId)])
  assert.deepEqual(ship.state.stores, before.ship.state.stores)
  assert.equal(await world.holder(host.podId), guest.runId)
  assert.equal(await world.holder(guest.podId), undefined)
  // No snapshot mixed the two planets.
  for (const { entities, catalogRevision } of guest.client.messages.filter(({ kind, self }) => kind === 'snapshot' && self)) {
    const regions = new Set(entities.map(({ position }) => position.frameId).filter(id => id.startsWith('planet:')))
    assert.deepEqual([...regions], ['planet:' + (catalogRevision === world.revisionOf(home) ? home : bare)])
  }

  assert.ok(fabricator().job)
  await world.elapse(world.core(), 21)
  // Core shows its last publication, which comes a moment after the ticks.
  assert.equal((await until(() => fabricator().tray)).itemId, 'field-marker-kit:v1')

  // Commands only count on the new planet. Asking again tells the same and moves nobody.
  assert.deepEqual((await there.move(proposalId, 'away')).result, moved.result)
  assert.equal(await walkRoute(guest.client, 'ship:' + guest.shipId, [0, 0]), 'failed')
  assert.equal(await walkRoute(guest.client, 'ship:' + host.shipId, [0, 2]), 'arrived')
  await host.client.see(({ entities }) => entities.find(({ id }) => id === guest.runId).position.offsets[2] !== '0.5')

  // Both regions go on from checkpoints of different age. Neither applies its part twice or forgets it.
  assert.equal(await world.core().close(), undefined)
  const heads = world.collection('simulation_checkpoint_heads')
  const { entries } = await heads.findOne({ _id: bare })
  assert.ok(entries.length > 1)
  await heads.updateOne({ _id: bare }, { $set: { entries: entries.slice(-1) } })
  await world.start()
  const metrics = world.core().simulation.metrics()
  assert.ok(BigInt(metrics[bare].restoredTick) < BigInt(metrics[home].restoredTick))
  for (const person of world.people) await world.enter(person)
  assert.equal(guest.client.last().catalogRevision, world.revisionOf(bare))
  await until(() => avatarsOf(guest.client).length === 2 && avatarsOf(neighbour.client).length === 1)
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 1)

  // Safe logout and the next entry use the pod on the new planet.
  assert.equal((await act(guest.client, 'enter-pod', host.podId)).status, 'accepted')
  const { result: { confirmationId } } = await guest.client.ask({ kind: 'prepare-logout' })
  assert.equal((await guest.client.ask({ kind: 'confirm-logout', confirmationId })).result.kind, 'safe-logout')
  await host.client.see(({ self, entities }) => self.pod?.state === 'foreign' && !entities.some(({ id }) => id === guest.runId))
  guest.client.ws.close()
  await world.enter(guest)

  // And back: a neighbour on the first planet gives a pod, and the own ship is in reach again.
  guest.regionId = bare
  const back = world.steps(neighbour, guest)
  await back.issue()
  const returned = await back.offer()
  assert.equal((await back.move(returned.proposalId)).result.kind, 'transferred')
  await guest.client.see(({ catalogRevision, self }) => catalogRevision === world.revisionOf(home) && self?.cargo)
  await host.client.see(({ entities }) => !entities.some(({ id }) => id === guest.runId))
  await guest.client.see(({ entities }) => entities.some(({ id }) => id === guest.shipId))
  assert.equal(await world.core().close(), undefined)
  await world.start()
  await prepare(world, guest, atMachine(guest.shipId, 'core'))
  await world.enter(guest)
})

test('a ship goes on by itself while its owner is on another planet', options, async t => {
  const world = await planets(t, { Host: other, Pilot: home, Friend: home })
  const [host, pilot, friend] = world.people
  await prepare(world, host, besidePod(host.shipId))
  await prepare(world, pilot, { kind: 'ship-local', supportId: pilot.shipId, position: [.9, 0, -3.6] })
  await prepare(world, friend, { kind: 'ship-local', supportId: pilot.shipId, position: [0, 0, 4.6] })
  for (const person of world.people) await world.enter(person)
  const ship = client => client.last().entities.find(({ id }) => id === pilot.shipId)
  await pilot.client.see(({ self }) => self.ship)
  assert.equal((await act(pilot.client, 'sit', pilot.shipId + ':cockpit')).status, 'accepted')
  assert.equal((await act(friend.client, 'close', pilot.shipId + ':entry')).status, 'accepted')
  await pilot.client.see(() => ship(pilot.client).door === 'closed')
  const { result: quote } = await pilot.client.ask({ kind: 'forecast-flight', program: 'takeoff' })
  assert.equal((await pilot.client.ask({ kind: 'start-flight', program: 'takeoff', shipRevision: pilot.client.last().self.ship.revision })).status, 'accepted')
  await pilot.client.see(() => ship(pilot.client).flight?.status === 'takeoff')

  const steps = world.steps(host, pilot)
  await steps.issue()
  const { proposalId } = await steps.offer()
  assert.equal((await steps.move(proposalId)).result.kind, 'transferred')
  await pilot.client.see(({ catalogRevision }) => catalogRevision === world.revisionOf(other))
  assert.equal(ship(pilot.client), undefined)
  // What the pilot dropped flies along with the ship.
  await world.elapse(world.core(), Math.ceil(quote.seconds) + 20)
  await friend.client.see(() => ship(friend.client).flight?.status === 'orbit')
  assert.equal((await pilot.client.ask({ kind: 'cancel-flight', shipRevision: '1' })).status, 'rejected')
  await world.restart()
  await world.enter(pilot)
  assert.equal(pilot.client.last().catalogRevision, world.revisionOf(other))
  const [loot] = await world.collection('character_loot_outcomes').find(notInOrbit).toArray()
  assert.deepEqual([loot.frame.kind, loot.frame.supportId, loot.frame.regionId], ['ship-local', pilot.shipId, home])
})

test('an offer between planets ends by itself, and with everything that it depends on', options, async t => {
  const world = await planets(t, { Host: bare, Guest: home, Second: other })
  const [host, guest, second] = world.people
  await prepare(world, host, besidePod(host.shipId))
  await prepare(world, second, besidePod(second.shipId))
  for (const person of world.people) await world.enter(person)
  const { issue, offer, submit, review, move, ended } = world.steps(host, guest)
  await issue()

  const expired = await offer()
  await world.elapse(world.core(), 61)
  await ended(expired.proposalId)

  // Another host, on a third planet, cannot replace an offer that still stands.
  const first = await offer()
  assert.equal((await world.steps(second, guest).submit()).kind, 'unavailable')
  await world.elapse(world.core(), 2)
  assert.equal(guest.client.last().self.transferRequest.proposalId, first.proposalId)
  // The guest may walk. The host may not leave the pod.
  await guest.client.ask({ kind: 'move', x: 1, y: 0 })
  await world.elapse(world.core(), 2)
  assert.ok(host.client.last().self.podOffer)
  await host.client.ask({ kind: 'walk-to', frameId: 'ship:' + host.shipId, x: .7, y: 4.25 })
  await ended(first.proposalId)
  assert.equal(await walkRoute(host.client, 'ship:' + host.shipId, [-.9, 1.4]), 'arrived')

  const rejected = await offer()
  assert.equal((await review(rejected.proposalId, 'reject')).result.kind, 'rejected')
  await ended(rejected.proposalId)

  const dropped = await offer()
  host.client.ws.close()
  await guest.client.see(({ self }) => !self.transferRequest)
  await world.enter(host)
  await ended(dropped.proposalId)

  const revoked = await offer()
  assert.equal((await guest.client.ask({ kind: 'revoke-transfer-code' })).status, 'accepted')
  await host.client.see(({ self }) => !self.podOffer)
  assert.equal((await move(revoked.proposalId)).status, 'rejected')
  assert.equal((await submit()).kind, 'unavailable')
  // A wrong code belongs to nobody, on no planet.
  guest.code = 'AAAAAAAA'
  assert.equal((await submit()).kind, 'unavailable')
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 0)
})

test('a transfer ends somebody who sleeps in the pod on the other planet only with the word of its owner', options, async t => {
  const world = await planets(t, { Host: bare, Guest: home, Sleeper: bare })
  const [host, guest, sleeper] = world.people
  await prepare(world, host, besidePod(host.shipId))
  await prepare(world, sleeper, besidePod(host.shipId), { mineral: 2 })
  for (const person of world.people) await world.enter(person)
  assert.equal((await act(sleeper.client, 'enter-pod', host.podId)).result.claimed, true)
  const { result: { confirmationId } } = await sleeper.client.ask({ kind: 'prepare-logout' })
  assert.equal((await sleeper.client.ask({ kind: 'confirm-logout', confirmationId })).result.kind, 'safe-logout')
  sleeper.client.ws.close()
  await host.client.see(({ self }) => self.pod?.state === 'foreign')

  const steps = world.steps(host, guest)
  await steps.issue()
  const { proposalId, confirm } = await steps.offer()
  assert.deepEqual(confirm, { runId: guest.runId, offlineRunId: sleeper.runId })
  assert.equal((await steps.move(proposalId)).status, 'rejected')
  assert.equal((await run(world, sleeper.runId)).status, 'alive')
  assert.equal((await host.client.ask({ kind: 'confirm-transfer-death', proposalId, ...confirm })).result.kind, 'confirmed')
  await host.client.see(({ self }) => self.podOffer && !self.podOffer.confirm)
  assert.equal((await steps.move(proposalId)).result.kind, 'transferred')
  assert.equal((await run(world, sleeper.runId)).status, 'dead')
  assert.equal(await world.holder(host.podId), guest.runId)
  // Each load lies on the planet where its character was.
  const loot = await world.collection('character_loot_outcomes').find(notInOrbit).toArray()
  assert.deepEqual(loot.map(({ runId, frame }) => [runId, frame.regionId]).sort(), [[guest.runId, home], [sleeper.runId, bare]].sort())
  await host.client.see(({ entities }) => entities.some(({ loot }) => loot))
  await world.restart()
  assert.equal((await run(world, sleeper.runId)).status, 'dead')
  const again = await world.core().connect(await sleeper.account.login())
  assert.equal((await again.ask({ kind: 'enter' })).result.kind, 'terminal')
})

test('an owner that is lost during a transfer leaves the character on exactly one planet', options, async t => {
  const world = await planets(t, { Host: bare, Guest: home })
  const [host, guest] = world.people
  await prepare(world, host, besidePod(host.shipId))
  for (const person of world.people) await world.enter(person)
  const steps = world.steps(host, guest)
  await steps.issue()

  // Lost before the outcome: nothing of it is there.
  const before = await steps.offer()
  await world.usurp()
  await assert.rejects(steps.move(before.proposalId, 'early'))
  await until(() => !world.core().simulation.ready())
  assert.ok(await world.core().close())
  assert.equal((await run(world, guest.runId)).frame.regionId, home)
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 0)
  await world.start()
  for (const person of world.people) await world.enter(person)

  // Lost after it, before any checkpoint holds it: both regions have it.
  await world.collection('transfer_invitations').updateOne({ _id: guest.runId }, { $unset: { proposal: '' } })
  const after = await steps.offer()
  assert.equal((await steps.move(after.proposalId, 'late')).result.kind, 'transferred')
  await world.usurp()
  await until(() => !world.core().simulation.ready())
  assert.ok(await world.core().close())
  await world.start()
  for (const person of world.people) await world.enter(person)
  await until(() => avatarsOf(guest.client).length === 2)
  assert.equal(guest.client.last().catalogRevision, world.revisionOf(bare))
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 1)
  assert.equal((await steps.move(after.proposalId, 'late')).result.kind, 'transferred')
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 1)
  guest.client.ws.close()
  await until(async () => (await world.collection('presence_records').findOne({ _id: guest.runId })).grace)
})

test('simultaneous offers in opposite directions both settle', options, async t => {
  const world = await planets(t, { Ada: home, Ben: bare, Cleo: home, Dan: bare })
  const [ada, ben, cleo, dan] = world.people
  for (const person of [ada, ben]) await prepare(world, person, besidePod(person.shipId))
  await Promise.all(world.people.map(world.enter))
  // Ada takes Dan in, and Ben takes Cleo.
  const pairs = [world.steps(ada, dan), world.steps(ben, cleo)]
  await Promise.all(pairs.map(({ issue }) => issue()))
  const offers = await Promise.all(pairs.map(({ offer }) => offer()))
  const moves = await Promise.all(pairs.map(({ move }, index) => move(offers[index].proposalId)))
  assert.deepEqual(moves.map(({ result }) => result.kind), ['transferred', 'transferred'])
  await until(() => avatarsOf(ada.client).join() === [ada.runId, dan.runId].sort().join() && avatarsOf(ben.client).join() === [ben.runId, cleo.runId].sort().join())
  assert.deepEqual([await world.holder(ada.podId), await world.holder(ben.podId)], [dan.runId, cleo.runId])
  await world.restart()
})

test('a region that does not answer in time is let go, and the next turn can begin', async () => {
  const turns = openJointTurns({ waitMs: 50, waiting: 4 }), tick = { tick: '7' }, effect = { request: {} }
  // Nobody holds still.
  await assert.rejects(turns.run('far', () => undefined, () => assert.fail('asked too early')), /did not answer/)
  // It holds still, but nobody decides in time. Later it is too late to count on it.
  let waiting, name
  const slow = turns.run('far', joint => { name = joint; waiting = turns.held(joint, tick, effect) }, () => new Promise(() => undefined))
  await until(() => waiting !== undefined)
  assert.equal(await waiting, null)
  assert.equal(turns.claim(name), undefined)
  void slow
  // A request that fails at once does not keep the other region waiting, and a decided one brings the change there.
  const began = Date.now()
  await assert.rejects(turns.run('far', joint => { waiting = turns.held(joint, tick, effect) }, async () => { throw Error('full') }), /full/)
  assert.equal(await waiting, null)
  assert.ok(Date.now() - began < 45)
  const heard = [], change = { kind: 'committed', receipt: '', sequence: '1', recovery: '{}' }
  const answer = await turns.run('far', joint => { waiting = turns.held(joint, tick, effect) }, async joint => {
    const turn = turns.claim(joint)
    assert.equal(turns.partner(joint).region, 'far')
    turn.settled(change)
    return 'done'
  }, (elsewhere, held) => heard.push([elsewhere, held.tick]))
  assert.deepEqual([answer, await waiting, heard], ['done', change, [[change, tick]]])
})
