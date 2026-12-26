const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { act, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { briefLease, connect, database, entryPoint, notInOrbit, online, settings, until } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const berth = [-2.2, 0, .5], beside = [-1.2, 0, .5]
const aboard = (shipId, position) => ({ kind: 'ship-local', supportId: shipId, position })
const holderOf = async (world, podId) => (await world.db.collection('spawn_bindings').findOne({ podId, active: true }))?.runId
const entity = (client, id) => client.last().entities.find(entry => entry.id === id)
const pods = ({ self }) => [self?.podId, self?.pod?.state]

/** Two characters whose Scouts are known. `place` puts each one somewhere before it enters. */
async function pair(t) {
  const world = await online(t, { visibility: { distanceM: 200 } })
  const core = await world.start()
  const [host, guest] = [await newCharacter(core, await world.account('Host')), await newCharacter(core, await world.account('Guest'))]
  return { world, core, host, guest }
}
async function enter(core, person) {
  person.client = await core.connect(await person.account.login())
  const { result } = await person.client.ask({ kind: 'enter' })
  if (result.kind !== 'terminal') await person.client.see(({ self }) => self)
  return result
}
async function sleep({ client }) {
  const { result: { confirmationId } } = await client.ask({ kind: 'prepare-logout' })
  assert.equal((await client.ask({ kind: 'confirm-logout', confirmationId })).result.kind, 'safe-logout')
  client.ws.close()
  await client.closed
}

test('entering the pod of a sleeping character warns first, and a confirmed claim kills it once', options, async t => {
  const { world, core, host, guest } = await pair(t)
  await prepare(world, host, aboard(host.shipId, berth), { mineral: 2 })
  await prepare(world, guest, aboard(host.shipId, beside), { biomass: 1 })
  await enter(core, host)
  await sleep(host)
  await enter(core, guest)
  assert.deepEqual(pods(guest.client.last()), [guest.podId, 'foreign'])
  const claim = () => act(guest.client, 'enter-pod', host.podId)
  const untouched = async () => {
    assert.deepEqual([await holderOf(world, host.podId), await holderOf(world, guest.podId)], [host.runId, guest.runId])
    assert.equal(entity(guest.client, guest.runId).posture, 'standing')
  }

  // The warning changes nothing. A cancelled or replaced one confirms nothing.
  const warned = (await claim()).result
  assert.deepEqual(Object.keys(warned).sort(), ['confirmationId', 'kind', 'podId'])
  assert.deepEqual([warned.kind, warned.podId], ['confirm-claim', host.podId])
  const confirm = ({ confirmationId }, podId = host.podId) => ({ kind: 'confirm-claim', podId, confirmationId })
  await untouched()
  assert.equal((await guest.client.ask({ kind: 'cancel-claim', confirmationId: warned.confirmationId })).status, 'accepted')
  assert.equal((await guest.client.ask(confirm(warned))).status, 'rejected')
  const replaced = (await claim()).result, latest = (await claim()).result
  assert.equal(await world.collection('pod_loss_confirmations').countDocuments(), 1)
  assert.equal((await guest.client.ask(confirm(replaced))).status, 'rejected')
  assert.equal((await guest.client.ask(confirm(latest, guest.podId))).status, 'rejected')
  await untouched()

  const operationId = randomUUID()
  const claimed = await guest.client.ask(confirm(latest), operationId)
  assert.deepEqual(claimed.result, { kind: 'in-pod', podId: host.podId, claimed: true })
  assert.deepEqual((await guest.client.ask(confirm(latest), operationId)).result, claimed.result)
  await guest.client.see(({ self }) => self.podId === host.podId && entity(guest.client, guest.runId).posture === 'in-pod')
  assert.deepEqual([await holderOf(world, host.podId), await holderOf(world, guest.podId)], [guest.runId, undefined])
  const outcomes = await world.collection('character_terminal_outcomes').find().toArray()
  assert.deepEqual(outcomes.map(({ _id, cause, podId }) => [_id, cause, podId]), [[host.runId, 'reassigned', host.podId]])
  const [loot] = await world.collection('character_loot_outcomes').find(notInOrbit).toArray()
  assert.deepEqual([loot.reason, loot.frame.supportId, loot.items.mineral], ['death', host.shipId, 2])
  // The claimant keeps what it carries. The Scout stays with its owner, dead or alive.
  assert.equal(guest.client.last().self.cargo.items.biomass, 1)
  assert.equal((await run(world, guest.runId)).ownedShipId, guest.shipId)
  assert.equal((await act(guest.client, 'sit', host.shipId + ':cockpit')).status, 'rejected')

  // Logging out is a separate decision, and the claimed pod keeps the character from now on.
  await sleep(guest)
  const back = await enter(core, guest)
  assert.deepEqual([back.kind, back.podId, back.frame.supportId], ['admitted', host.podId, host.shipId])
  const died = await enter(core, host)
  assert.deepEqual([died.kind, died.outcome.cause], ['terminal', 'reassigned'])
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 1)
  assert.equal(core.simulation.ready(), true)
})

test('a warning is void once the sleeper is back, and a pod whose character is awake elsewhere changes hands at once', options, async t => {
  const { world, core, host, guest } = await pair(t)
  await prepare(world, host, aboard(host.shipId, berth))
  await prepare(world, guest, aboard(host.shipId, beside))
  await enter(core, host)
  await sleep(host)
  await enter(core, guest)
  const { confirmationId } = (await act(guest.client, 'enter-pod', host.podId)).result
  await enter(core, host)
  await guest.client.see(({ self }) => self.pod.state === 'occupied')
  assert.equal((await guest.client.ask({ kind: 'confirm-claim', podId: host.podId, confirmationId })).status, 'rejected')
  assert.equal((await act(guest.client, 'enter-pod', host.podId)).status, 'rejected')
  assert.equal((await run(world, host.runId)).status, 'alive')

  // The host walks out of reach of its own pod.
  assert.equal((await host.client.ask({ kind: 'walk-to', frameId: 'ship:' + host.shipId, x: .7, y: 4.25 })).status, 'accepted')
  await host.client.see(({ self }) => self.route === 'arrived')
  assert.deepEqual(pods(host.client.last()), [host.podId, undefined])
  assert.equal((await act(host.client, 'enter-pod', host.podId)).status, 'rejected')
  assert.equal((await act(host.client, 'enter-pod', guest.podId)).status, 'rejected')
  assert.equal((await act(guest.client, 'enter-pod', guest.podId)).status, 'rejected')
  assert.equal((await act(guest.client, 'enter-pod', 'another-pod')).status, 'rejected')

  await guest.client.see(({ self }) => self.pod.state === 'foreign')
  assert.deepEqual((await act(guest.client, 'enter-pod', host.podId)).result, { kind: 'in-pod', podId: host.podId, claimed: true })
  // The host lives on and sees at once that it has no pod.
  await host.client.see(({ self }) => self && self.podId === undefined)
  assert.equal((await run(world, host.runId)).status, 'alive')
  assert.equal(await world.collection('character_terminal_outcomes').countDocuments(), 0)

  // It cannot take the pod back while someone is inside. Once that one steps out, it can.
  await host.client.ask({ kind: 'walk-to', frameId: 'ship:' + host.shipId, x: -.9, y: 1.4 })
  await host.client.see(({ self }) => self.pod?.state === 'occupied')
  assert.equal((await act(host.client, 'enter-pod', host.podId)).status, 'rejected')
  await guest.client.ask({ kind: 'move', x: 0, y: -1 })
  await host.client.see(({ self }) => self.pod?.state === 'foreign')
  await guest.client.ask({ kind: 'move', x: 0, y: 0 })
  assert.equal((await act(host.client, 'enter-pod', host.podId)).result.claimed, true)
  await guest.client.see(({ self }) => self && self.podId === undefined)
  assert.deepEqual([await holderOf(world, host.podId), await holderOf(world, guest.podId)], [host.runId, undefined])
  assert.equal(core.simulation.ready(), true)
})

test('a pod without power or condition cannot be claimed', options, async t => {
  const { world, core, host, guest } = await pair(t)
  await prepare(world, guest, aboard(host.shipId, beside))
  await world.collection('stasis_pods').updateOne({ _id: host.podId }, { $set: { status: 'disabled' } })
  await enter(core, guest)
  assert.equal((await act(guest.client, 'enter-pod', host.podId)).status, 'rejected')
  assert.equal(await holderOf(world, host.podId), host.runId)
  assert.equal(await holderOf(world, guest.podId), guest.runId)
})

test('killing Core right after a confirmed claim neither revives the sleeper nor repeats its death', { timeout: 120_000 }, async t => {
  const world = await database(t)
  const { port, start } = await entryPoint(world, { simulation: { ...settings.simulation, ...briefLease } })
  let core = await start()
  const server = { connect: token => connect(`ws://127.0.0.1:${port}${gameplayPath}`, token) }
  const [host, guest] = [await newCharacter(server, await world.account('Host')), await newCharacter(server, await world.account('Guest'))]
  await prepare(world, host, aboard(host.shipId, berth), { mineral: 2 })
  await prepare(world, guest, aboard(host.shipId, beside))
  await enter(server, host)
  await sleep(host)
  await enter(server, guest)
  // The claim follows a checkpoint in which the sleeper is still alive, so recovery has to apply it again.
  const saved = async () => (await world.db.collection('simulation_checkpoint_heads').findOne({})).publishedAt.getTime()
  const before = await saved()
  await until(async () => await saved() !== before, 'No checkpoint was saved')
  const { result: { confirmationId } } = await act(guest.client, 'enter-pod', host.podId)
  const claim = { kind: 'confirm-claim', podId: host.podId, confirmationId }, operationId = randomUUID()
  const checkpoint = await saved(), { result } = await guest.client.ask(claim, operationId)
  assert.equal(result.kind, 'in-pod')
  assert.equal(await saved(), checkpoint)
  assert.ok(core.child.kill('SIGKILL'))
  await core.exited
  await guest.client.closed
  await world.endAbandonedTransactions()
  await until(async () => (await world.db.collection('simulation_metadata').findOne({ _id: 'universe' })).expiresAt < new Date())
  core = await start()
  const back = await enter(server, guest)
  assert.deepEqual([back.podId, back.frame.supportId], [host.podId, host.shipId])
  assert.equal(entity(guest.client, guest.runId).posture, 'in-pod')
  assert.deepEqual((await guest.client.ask(claim, operationId)).result, result)
  assert.equal((await enter(server, host)).outcome.cause, 'reassigned')
  for (const name of ['character_terminal_outcomes', 'character_loot_outcomes']) assert.equal(await world.db.collection(name).countDocuments(notInOrbit), 1)
  // The pod wears for its new occupant and nobody else.
  await sleep(guest)
  assert.equal((await enter(server, guest)).podId, host.podId)
})
