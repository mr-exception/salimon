const assert = require('node:assert/strict')
const { test } = require('node:test')
const { canonicalStarterSiteKey } = require('../../dist/characters/provisioning')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { freshSurvival, METER } = require('../../dist/survival/survival')
const { machine } = require('./cargo-fixture.cjs')
const { notInOrbit, online, until, wholeZone } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const presence = (world, runId) => world.collection('presence_records').findOne({ _id: runId })
const run = (world, runId) => world.collection('characters').findOne({ _id: runId })

async function newCharacter(core, account) {
  const client = await core.connect(await account.login())
  const { result } = await client.ask({ kind: 'provision' })
  assert.equal(result.kind, 'provisioned')
  return { client, ...result }
}

/** Skip the walk: place a character that has not entered yet. */
async function place(world, { runId, shipId }, position) {
  const { frame } = await run(world, runId)
  await world.collection('characters').updateOne({ _id: runId },
    { $set: { frame: { ...frame, kind: 'ship-local', supportId: shipId, position } } })
}

test('login, provisioning and entry are distinct and place one character at its canonical site', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const account = await world.account('Pioneer')
  const client = await core.connect(await account.login())
  assert.deepEqual(client.last().entities, [])
  assert.deepEqual((await client.ask({ kind: 'enter' })).result, { kind: 'no-run' })
  assert.equal(await world.collection('characters').countDocuments(), 0)
  assert.equal((await client.ask({ kind: 'leave' })).status, 'rejected')

  const first = await client.ask({ kind: 'provision' }, 'first-run')
  assert.equal(first.status, 'accepted')
  assert.deepEqual((await client.ask({ kind: 'provision' }, 'first-run')).result, first.result)
  assert.equal((await client.ask({ kind: 'provision' }, 'another-run')).status, 'rejected')
  for (const name of ['characters', 'ship_custody', 'stasis_pods', 'starter_site_reservations']) {
    assert.equal(await world.collection(name).countDocuments(), 1, name)
  }
  assert.equal(await world.collection('presence_records').countDocuments(), 0)
  assert.equal(client.last().self, undefined)

  const { runId, shipId, podId } = first.result
  const entered = await client.ask({ kind: 'enter' })
  assert.equal(entered.result.kind, 'admitted')
  assert.equal(entered.result.podId, podId)
  const { frame } = await run(world, runId)
  assert.equal(frame.kind, 'planet-fixed')
  assert.deepEqual(entered.result.frame, frame)
  await client.see(({ self }) => self?.characterId === runId)
  const { entities } = client.last()
  assert.deepEqual(entities.filter(({ kind }) => kind !== 'object').map(entity => [entity.kind, entity.id]), [['character', runId], ['ship', shipId]])
  assert.deepEqual(entities[0].position.offsets.map(Number), frame.position)
  assert.equal((await client.ask({ kind: 'enter' })).status, 'rejected')
  assert.equal(core.simulation.ready(), true)
})

test('replacement, revocation and grace expiry settle once and return the character to its bound pod', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const account = await world.account('Wanderer')
  const { client: first, runId, podId, shipId } = await newCharacter(core, account)
  await first.ask({ kind: 'enter' })
  const { frame: landing } = await run(world, runId)

  const second = await core.connect(await account.login())
  assert.equal(await first.closed, 1008)
  const resumed = await second.ask({ kind: 'enter' })
  assert.equal(resumed.result.kind, 'reconnected')
  assert.deepEqual(resumed.result.frame, landing)
  assert.equal((await presence(world, runId)).grace, undefined)

  await world.auth.revokeAll(account.id)
  assert.equal(await second.closed, 1008)
  const { grace } = await until(async () => { const row = await presence(world, runId); return row.grace && row })
  assert.equal(BigInt(grace.expiresAtTick) - BigInt(grace.startedAtTick), 3600n)
  await world.elapse(core, 40)
  assert.equal((await presence(world, runId)).state, 'online')
  await world.elapse(core, 21)
  await until(async () => (await presence(world, runId)).state === 'offline')
  const loot = await world.collection('character_loot_outcomes').find(notInOrbit).toArray()
  assert.equal(loot.length, 1)
  assert.equal(loot[0].reason, 'unsafe-logout')
  assert.deepEqual(loot[0].frame, landing)
  assert.ok(loot[0].equipment.length > 0)
  assert.equal((await run(world, runId)).status, 'alive')

  const third = await core.connect(await account.login())
  const returned = await third.ask({ kind: 'enter' })
  assert.equal(returned.result.kind, 'admitted')
  const pod = await world.collection('stasis_pods').findOne({ _id: podId })
  assert.deepEqual(returned.result.frame, pod.frame)
  await third.see(({ self, entities }) => self && entities.some(entity => entity.id === shipId) && entities.some(({ id }) => id === 'loot:' + loot[0]._id))
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 1)
})

test('confirmed logout in the assigned pod keeps gear; leaving elsewhere drops it once', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const account = await world.account('Sleeper')
  const character = await newCharacter(core, account)
  const { client, runId, podId } = character
  const pod = await world.collection('stasis_pods').findOne({ _id: podId })
  await place(world, character, pod.frame.position)
  await client.ask({ kind: 'enter' })
  const { carried } = await run(world, runId)

  const cancelled = (await client.ask({ kind: 'prepare-logout' })).result
  assert.ok(cancelled.warning.survivedTicks > 0)
  assert.equal((await client.ask({ kind: 'cancel-logout', confirmationId: cancelled.confirmationId })).status, 'accepted')
  assert.equal((await client.ask({ kind: 'confirm-logout', confirmationId: cancelled.confirmationId })).status, 'rejected')
  const { confirmationId } = (await client.ask({ kind: 'prepare-logout' })).result
  const exit = await client.ask({ kind: 'confirm-logout', confirmationId }, 'sleep')
  assert.equal(exit.result.kind, 'safe-logout')
  assert.deepEqual((await client.ask({ kind: 'confirm-logout', confirmationId }, 'sleep')).result, exit.result)
  assert.equal((await presence(world, runId)).state, 'offline')
  await client.see(({ self }) => !self)
  client.ws.close()
  await client.closed

  const awake = await core.connect(await account.login())
  assert.deepEqual((await awake.ask({ kind: 'enter' })).result.frame, pod.frame)
  assert.deepEqual((await run(world, runId)).carried, carried)
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 0)

  const left = await awake.ask({ kind: 'leave' }, 'leave')
  assert.equal(left.result.kind, 'offline')
  assert.deepEqual((await awake.ask({ kind: 'leave' }, 'leave')).result, left.result)
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 1)
  assert.deepEqual((await run(world, runId)).carried.inventory.equipment.instances, [])
})

test('a character away from its pod cannot log out safely, and death requires a fresh explicit run', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const account = await world.account('Mortal')
  const { client, runId, podId, shipId } = await newCharacter(core, account)
  await client.ask({ kind: 'enter' })
  assert.equal((await client.ask({ kind: 'prepare-logout' })).status, 'rejected')
  await world.collection('stasis_pods').updateOne({ _id: podId }, { $set: { status: 'disabled' } })
  const death = await client.ask({ kind: 'leave' })
  assert.equal(death.result.kind, 'terminal')
  const again = await client.ask({ kind: 'enter' })
  assert.equal(again.result.kind, 'terminal')
  assert.equal(again.result.outcome._id, runId)
  assert.equal(await world.collection('characters').countDocuments(), 1)

  const next = (await client.ask({ kind: 'provision' })).result
  assert.notEqual(next.runId, runId)
  assert.notEqual(next.shipId, shipId)
  assert.equal((await client.ask({ kind: 'enter' })).result.runId, next.runId)
  assert.equal((await run(world, runId)).status, 'dead')

  // The dead character's intact Scout keeps its site. Other accounts still find room.
  const accounts = await Promise.all(['Third', 'Fourth', 'Fifth'].map(name => world.account(name)))
  const others = await Promise.all(accounts.map(entry => newCharacter(core, entry)))
  for (const other of others) assert.equal((await other.client.ask({ kind: 'enter' })).result.runId, other.runId)
  const reservations = world.collection('starter_site_reservations')
  assert.equal(await reservations.countDocuments(), 5)
  assert.equal(await reservations.countDocuments({ shipId }), 1)

  // Reserve the rest of the zone. Exhaustion refuses cleanly and leaves the owner live.
  const { source, world: publication } = await openStarterCatalog()
  await Promise.all(publication.starter.sites.map(site => reservations.updateOne(
    { _id: canonicalStarterSiteKey(source.arrival.bodyId, site.id) }, { $setOnInsert: { reserved: true } }, { upsert: true })))
  assert.equal(await reservations.countDocuments(), 16)
  const latecomer = await world.account('Latecomer')
  const late = await core.connect(await latecomer.login())
  assert.equal((await late.ask({ kind: 'provision' })).status, 'unavailable')
  const session = await world.collection('sessions').findOne({ accountId: latecomer.id })
  assert.equal(session.gameplayRevision ?? 0, 0, 'a refused attempt must roll back its session lock')
  assert.equal(await world.collection('characters').countDocuments(), 5)
  assert.equal(core.simulation.ready(), true)
})

test('restart and crash cost no gear, void the old grace window and resume in place', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Survivor')
  const { client, runId } = await newCharacter(core, account)
  await client.ask({ kind: 'enter' })
  const { frame, carried } = await run(world, runId)
  assert.equal(await core.close(), undefined)
  assert.equal(await client.closed, 1001)
  assert.equal((await presence(world, runId)).grace, undefined)

  core = await world.start()
  await world.elapse(core, 65)
  assert.equal((await presence(world, runId)).state, 'online')
  let current = await core.connect(await account.login())
  assert.deepEqual(current.last().entities, [])
  const resumed = await current.ask({ kind: 'enter' })
  assert.equal(resumed.result.kind, 'reconnected')
  assert.deepEqual(resumed.result.frame, frame)

  // Lose the network, then lose the owner before the window ends and before another checkpoint.
  current.ws.terminate()
  await until(async () => (await presence(world, runId)).grace)
  await world.collection('simulation_metadata').updateOne({ _id: 'universe' }, { $set: { expiresAt: new Date(0) } })
  const successor = await world.start()
  assert.ok(await core.close() instanceof Error)
  await world.elapse(successor, 65)
  assert.equal((await presence(world, runId)).state, 'online')
  current = await successor.connect(await account.login())
  assert.equal((await current.ask({ kind: 'enter' })).result.kind, 'reconnected')
  assert.equal((await presence(world, runId)).grace, undefined)
  assert.deepEqual((await run(world, runId)).carried, carried)
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 0)
})

test('approved transfer moves the invitee once, drops gear at departure and stores no code', options, async t => {
  const world = await online(t, { visibility: wholeZone })
  const core = await world.start()
  const host = await newCharacter(core, await world.account('Host'))
  const guest = await newCharacter(core, await world.account('Guest'))
  const pod = await world.collection('stasis_pods').findOne({ _id: host.podId })
  await place(world, host, [pod.frame.position[0] + 1, 0, pod.frame.position[2]])
  await host.client.ask({ kind: 'enter' })
  await guest.client.ask({ kind: 'enter' })
  const departure = (await run(world, guest.runId)).frame
  const journal = await until(() => world.collection('field_journals').findOne({ _id: guest.runId }))
  assert.equal(journal.visits.entries.length, 1)

  const issued = await guest.client.ask({ kind: 'issue-transfer-code' }, 'issue')
  const { code } = issued.result
  assert.match(code, /^[A-Za-z0-9]{8}$/)
  assert.equal((await guest.client.ask({ kind: 'issue-transfer-code' }, 'issue')).result.code, undefined)
  const wrong = code[0] === 'A' ? 'B' + code.slice(1) : 'A' + code.slice(1)
  assert.equal((await host.client.ask({ kind: 'submit-transfer', podId: host.podId, code: wrong })).result.kind, 'unavailable')
  const pending = (await host.client.ask({ kind: 'submit-transfer', podId: host.podId, code }, 'submit')).result
  assert.equal(pending.kind, 'pending')
  const { proposalId } = pending.request
  await guest.client.see(({ self }) => self?.transferRequest?.proposalId === proposalId)
  const requestedAt = BigInt(guest.client.last().tick)
  await host.client.see(({ self, tick }) => self && BigInt(tick) >= requestedAt)
  assert.equal(host.client.last().self.transferRequest, undefined)

  assert.equal((await guest.client.ask({ kind: 'commit-transfer', proposalId })).status, 'rejected')
  assert.equal((await run(world, guest.runId)).frame.kind, 'planet-fixed')
  const prompt = (await guest.client.ask({ kind: 'review-transfer', proposalId, decision: 'read' })).result
  assert.equal(prompt.hostName, 'Host')
  assert.equal(JSON.stringify(prompt).includes('position'), false)
  assert.equal((await guest.client.ask({ kind: 'review-transfer', proposalId, decision: 'approve' })).result.kind, 'approved')
  const moved = await guest.client.ask({ kind: 'commit-transfer', proposalId }, 'move')
  assert.equal(moved.result.kind, 'transferred')
  assert.deepEqual((await guest.client.ask({ kind: 'commit-transfer', proposalId }, 'move')).result, moved.result)
  const arrived = await run(world, guest.runId)
  assert.deepEqual(arrived.frame, pod.frame)
  assert.equal(arrived.ownedShipId, guest.shipId)
  assert.deepEqual(arrived.carried.inventory.equipment.instances, [])
  assert.deepEqual(await world.collection('field_journals').findOne({ _id: guest.runId }), journal)
  const loot = await world.collection('character_loot_outcomes').find(notInOrbit).toArray()
  assert.equal(loot.length, 1)
  assert.deepEqual(loot[0].frame, departure)
  await host.client.see(({ entities }) => [guest.runId, 'loot:' + loot[0]._id].every(id => entities.some(entity => entity.id === id)))
  assert.equal((await host.client.ask({ kind: 'submit-transfer', podId: host.podId, code })).result.kind, 'unavailable')
  for (const { name } of await world.db.listCollections().toArray()) {
    const rows = await world.collection(name).find().toArray()
    assert.equal(JSON.stringify(rows).includes(code), false, name)
  }

  // The host gave away its only pod, so ending the session is permanent.
  assert.equal((await host.client.ask({ kind: 'leave' })).result.kind, 'terminal')
})

test('characters see each other walk, board through the aft door, stop on connection loss and keep their place', options, async t => {
  const world = await online(t, { visibility: wholeZone })
  let core = await world.start()
  const account = await world.account('Walker')
  const walker = await newCharacter(core, account)
  const other = await newCharacter(core, await world.account('Watcher'))
  assert.equal((await walker.client.ask({ kind: 'move', x: 0, y: -1 })).status, 'rejected')
  const entered = (await walker.client.ask({ kind: 'enter' })).result
  await other.client.ask({ kind: 'enter' })
  await other.client.see(({ self }) => self)
  const at = (client, runId) => client.last().entities.find(entity => entity.id === runId)?.position
  const offset = (client, runId, axis) => Number(at(client, runId).offsets[axis])
  const [, , landingZ] = entered.frame.position
  // A receipt confirms admission. The snapshot that names the input shows its effect.
  const halt = async client => {
    const { status, sequence } = await client.ask({ kind: 'move', x: 0, y: 0 })
    assert.equal(status, 'accepted')
    await client.see(({ self }) => self.lastProcessedInputSequence === sequence)
    return at(client, walker.runId)
  }

  // The other player observes the walk, and the acknowledgement names the applied input.
  const push = await walker.client.ask({ kind: 'move', x: 0, y: -1 })
  assert.equal(push.status, 'accepted')
  await walker.client.see(({ self }) => self?.lastProcessedInputSequence === push.sequence)
  await other.client.see(() => offset(other.client, walker.runId, 2) < landingZ - .5)
  await walker.client.see(() => at(walker.client, walker.runId).frameId === 'ship:' + walker.shipId)
  const aboard = await halt(walker.client)

  // A hull hides nobody. The outside watcher and the boarded walker still see each other.
  await other.client.see(({ entities }) => entities.some(({ id }) => id === walker.shipId) &&
    JSON.stringify(at(other.client, walker.runId)) === JSON.stringify(aboard))
  assert.equal(at(walker.client, other.runId).frameId.split(':')[0], 'planet')

  // A lifecycle request settles while the character keeps its walked position.
  await walker.client.ask({ kind: 'issue-transfer-code' })
  assert.deepEqual(await halt(walker.client), aboard)

  // Loss of the connection drops the held input. The character resumes where it stopped.
  await walker.client.ask({ kind: 'move', x: 0, y: 1 })
  walker.client.ws.terminate()
  await until(async () => (await presence(world, walker.runId)).grace)
  const again = await core.connect(await account.login())
  const resumed = (await again.ask({ kind: 'enter' })).result
  assert.equal(resumed.kind, 'reconnected')
  await world.elapse(core, 2)
  await again.see(({ self }) => self?.lastProcessedInputSequence === '0')
  assert.deepEqual(at(again, walker.runId).offsets.map(Number), resumed.frame.position)

  // A clean restart recovers the walked position from the final checkpoint.
  await again.ask({ kind: 'move', x: 1, y: 0 })
  await world.elapse(core, 5)
  const stopped = await halt(again)
  assert.equal(await core.close(), undefined)
  core = await world.start()
  const back = await core.connect(await account.login())
  assert.equal((await back.ask({ kind: 'enter' })).result.kind, 'reconnected')
  await back.see(({ self }) => self)
  assert.deepEqual(at(back, walker.runId), stopped)
  assert.equal(core.simulation.ready(), true)
})

test('the visibility setting limits who a character sees', options, async t => {
  const world = await online(t, { visibility: { distanceM: 15 } })
  const core = await world.start()
  const first = await newCharacter(core, await world.account('Near'))
  const second = await newCharacter(core, await world.account('Far'))
  await first.client.ask({ kind: 'enter' })
  await second.client.ask({ kind: 'enter' })
  await second.client.see(({ self }) => self)
  const { tick } = second.client.last()
  await first.client.see(entry => entry.self && BigInt(entry.tick) >= BigInt(tick))
  for (const { client, runId, shipId } of [first, second]) {
    assert.deepEqual(client.last().entities.filter(({ kind }) => kind !== 'object').map(({ id }) => id), [runId, shipId])
  }
})

async function walkTo(world, core, client, frameId, [x, y]) {
  const { status, sequence } = await client.ask({ kind: 'walk-to', frameId, x, y })
  assert.equal(status, 'accepted')
  await world.elapse(core, 10)
  await client.see(({ self }) => self?.lastProcessedInputSequence === sequence && ['arrived', 'failed'].includes(self.route))
  return client.last().self.route
}
const act = (client, action, targetId) => client.ask({ kind: 'interact', action, targetId })
const entity = (client, id) => client.last().entities.find(entry => entry.id === id)

test('a new character walks to its own pod, logs out safely and keeps its gear', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const account = await world.account('Homebody')
  const { client, runId, shipId, podId } = await newCharacter(core, account)
  await client.ask({ kind: 'enter' })
  const { carried } = await run(world, runId)
  assert.equal((await act(client, 'enter-pod', podId)).status, 'rejected')
  assert.equal(await walkTo(world, core, client, 'ship:' + shipId, [-1.2, .5]), 'arrived')
  assert.equal((await client.ask({ kind: 'prepare-logout' })).status, 'rejected')
  assert.equal((await act(client, 'enter-pod', 'another-pod')).status, 'rejected')
  assert.equal((await act(client, 'enter-pod', podId)).result.kind, 'in-pod')
  await client.see(() => entity(client, runId)?.posture === 'in-pod')
  const { confirmationId } = (await client.ask({ kind: 'prepare-logout' })).result
  assert.equal((await client.ask({ kind: 'confirm-logout', confirmationId })).result.kind, 'safe-logout')
  assert.equal((await client.ask({ kind: 'move', x: 1, y: 0 })).status, 'rejected')
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 0)
  assert.deepEqual((await run(world, runId)).carried, carried)
})

test('only the owner takes a powered pilot chair, and a guest can use the door', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Captain')
  const owner = await newCharacter(core, account)
  const guest = await newCharacter(core, await world.account('Passenger'))
  const frame = 'ship:' + owner.shipId, chair = owner.shipId + ':cockpit', door = owner.shipId + ':entry'
  // Start the guest at the owner's Scout. The zone's sites can lie beyond one route.
  await place(world, { runId: guest.runId, shipId: owner.shipId }, [-1.2, 0, 1.9])
  await owner.client.ask({ kind: 'enter' })
  await guest.client.ask({ kind: 'enter' })
  assert.equal((await act(owner.client, 'sit', chair)).status, 'rejected')
  assert.equal(await walkTo(world, core, owner.client, frame, [.9, -3.6]), 'arrived')
  assert.equal((await act(owner.client, 'sit', chair)).result.kind, 'seated')
  await guest.client.see(() => entity(guest.client, owner.runId)?.posture === 'seated')

  assert.equal((await act(guest.client, 'close', door)).status, 'rejected')
  assert.equal(await walkTo(world, core, guest.client, frame, [0, 4.6]), 'arrived')
  assert.equal((await act(guest.client, 'close', door)).status, 'accepted')
  await owner.client.see(() => entity(owner.client, owner.shipId)?.door === 'closed')
  assert.equal(await walkTo(world, core, guest.client, frame, [0, 7]), 'failed')
  assert.equal(await walkTo(world, core, guest.client, frame, [.9, -3.6]), 'arrived')
  assert.equal((await act(guest.client, 'sit', chair)).status, 'rejected')

  assert.equal((await act(owner.client, 'stand', chair)).status, 'accepted')
  await guest.client.see(() => entity(guest.client, owner.runId)?.posture === 'standing')
  assert.equal((await act(owner.client, 'sit', chair)).status, 'accepted')
  owner.client.ws.terminate()
  await guest.client.see(() => entity(guest.client, owner.runId)?.posture === 'standing')

  // The door is physical state, so a clean restart keeps it closed.
  assert.equal(await core.close(), undefined)
  core = await world.start()
  const back = await core.connect(await account.login())
  await back.ask({ kind: 'enter' })
  await back.see(() => entity(back, owner.shipId)?.door === 'closed')
  assert.equal(entity(back, owner.runId).posture, 'standing')
})

test('tiredness follows a character out of the world, turns into rest there and stops an exhausted one from working', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Sleeper')
  const { client, runId, shipId, podId } = await newCharacter(core, account)
  await place(world, { runId, shipId }, [-1.2, 0, .5])
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.vitals)
  await world.elapse(core, 60)
  await client.see(({ self }) => self.vitals.fatigue <= 1 - 3500 / 3_888_000)
  const awake = client.last().self.vitals
  assert.equal(awake.health, 200)
  await act(client, 'enter-pod', podId)
  const { confirmationId } = (await client.ask({ kind: 'prepare-logout' })).result
  assert.equal((await client.ask({ kind: 'confirm-logout', confirmationId })).result.kind, 'safe-logout')
  const { vitals } = await run(world, runId)
  assert.ok(vitals.activeTicks >= 3500 && vitals.fatigue === 3_888_000 - vitals.activeTicks)
  // Rest is three times as fast as tiring, also through a restart.
  assert.equal(await core.close(), undefined)
  core = await world.start()
  await world.elapse(core, 40)
  const rested = await core.connect(await account.login())
  await rested.ask({ kind: 'enter' })
  await rested.see(({ self }) => self?.vitals)
  assert.ok(rested.last().self.vitals.fatigue > awake.fatigue)

  // Someone exhausted, whose rest would only start after this test, is beside the chair but cannot take it.
  const other = await newCharacter(core, await world.account('Insomniac'))
  const chair = other.shipId + ':cockpit'
  await place(world, other, [.9, 0, -3.6])
  await world.collection('characters').updateOne({ _id: other.runId }, { $set: { vitals: { ...vitals, fatigue: 0, recoveryTicks: 0, offlineAtMs: 1e14 }, 'carried.inventory.items': { mineral: 1 } } })
  await other.client.ask({ kind: 'enter' })
  await other.client.see(({ self }) => self?.vitals?.fatigue === 0)
  assert.equal((await act(other.client, 'sit', chair)).status, 'rejected')
  assert.equal((await other.client.ask({ kind: 'drop-items', itemId: 'mineral', count: 1, carriedRevision: other.client.last().self.cargo.revision })).status, 'rejected')
})

test('a player makes and eats a ration once, and someone who starves dies and leaves their load', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const ration = 'ration:v1'
  const cook = await newCharacter(core, await world.account('Cook'))
  const { client, runId } = cook
  await place(world, cook, [-.6, 0, 3.9])
  const setVitals = ({ runId }, vitals, items) => world.collection('characters').updateOne({ _id: runId },
    { $set: { vitals: { ...freshSurvival(1e14), ...vitals }, 'carried.inventory.items': items } })
  await setVitals(cook, { hunger: METER / 2 }, { biomass: 2 })
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.ship)
  await client.ask(machine(client, 'start-job', { machine: 'fabricator', recipeId: ration }))
  await world.elapse(core, 21)
  await client.see(({ self }) => self.ship.fabricator.output)
  assert.deepEqual(client.last().self.ship.fabricator.output, { jobId: 1, recipeId: ration })
  assert.equal((await client.ask(machine(client, 'claim-output', { machine: 'fabricator', jobId: 1 }))).status, 'accepted')
  await client.see(({ self }) => self.cargo.items[ration] === 1)
  const { cargo, vitals } = client.last().self
  const eat = itemId => ({ kind: 'eat', itemId, carriedRevision: cargo.revision })
  assert.equal((await client.ask(eat('biomass'))).status, 'rejected')
  const eaten = await client.ask(eat(ration), 'meal')
  assert.equal(eaten.status, 'accepted')
  assert.deepEqual((await client.ask(eat(ration), 'meal')).result, eaten.result)
  assert.equal((await client.ask(eat(ration))).status, 'rejected')
  await client.see(({ self }) => self.vitals.hunger > vitals.hunger)
  const { self } = client.last()
  assert.deepEqual(self.cargo.items, { biomass: 1, 'gathering-tool': 1 })
  assert.ok(self.vitals.hunger > .88 && self.vitals.hunger < .9)
  assert.deepEqual((await run(world, runId)).carried.inventory.items, { biomass: 1, 'gathering-tool': 1 })

  const starving = await newCharacter(core, await world.account('Lost'))
  await setVitals(starving, { hunger: 0, health: 1 }, { mineral: 2 })
  await starving.client.ask({ kind: 'enter' })
  await starving.client.see(({ self }) => self?.vitals)
  await world.elapse(core, 11)
  await starving.client.see(({ self }) => !self)
  const dead = await run(world, starving.runId)
  assert.deepEqual([dead.status, dead.carried.inventory.items], ['dead', {}])
  const again = (await starving.client.ask({ kind: 'enter' })).result
  assert.deepEqual([again.kind, again.outcome.cause], ['terminal', 'starvation'])
  const [left, ...others] = await world.collection('character_loot_outcomes').find(notInOrbit).toArray()
  assert.deepEqual([left.items, others.length], [{ mineral: 2, 'gathering-tool': 1 }, 0])
  assert.equal((await starving.client.ask({ kind: 'provision' })).status, 'accepted')
  assert.equal(core.simulation.ready(), true)
})
