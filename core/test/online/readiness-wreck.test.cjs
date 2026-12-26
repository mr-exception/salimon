const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { settings } = require('./fixture.cjs')
const { accepted, begin, deployment, entity, makeStabilizer, place, walk: walkOn } = require('./readiness-fixture.cjs')

/** After a kill, the next Core waits until the lease of the last one has ended. */
const leaseS = settings.simulation.leaseMs / 1000 + 5
const wreckId = 'wreck:orbital-0', inside = 'wreck:' + wreckId

/** Players act only through the public HTTP and gameplay protocol of the compiled Core. Only its clock is moved. */
test('a signed-in player stops the wreck in orbit, boards it and takes its cargo, through kills of Core', { timeout: 240_000 }, async t => {
  const world = await deployment(t, { simulation: { ...settings.simulation, tickDebt: 86_400 * 60 },
    clock: { ...settings.clock, maxSampleAgeMs: 30_000, maxUncertaintyMs: 30_000 } }, { advancing: true })
  let core = await world.start()
  await world.register('Salvager')
  const session = await world.signIn('Salvager'), joined = await world.join(session)
  const player = { session, client: joined, ...await begin(joined) }, { shipId, runId } = player, own = 'ship:' + shipId
  const ship = () => player.client.last().self.ship, wreck = () => entity(player.client, wreckId), beside = () => ship().stabilizers.beside
  const status = () => entity(player.client, shipId)?.flight?.status
  const walk = (frameId, spot) => walkOn(core, player.client, frameId, spot)
  const door = action => accepted(player.client, { kind: 'interact', action, targetId: shipId + ':entry' })
  const pilot = action => accepted(player.client, { kind: 'interact', action, targetId: shipId + ':cockpit' })
  async function until(ready, label, stepS = 5) {
    for (let steps = 0; !await ready() && steps < 120; steps++) await core.advance(stepS)
    assert.ok(await ready(), label)
  }
  async function kill(downtimeS = leaseS) {
    core = await world.relaunch(core, [player], 'SIGKILL', Math.max(leaseS, Math.ceil(downtimeS)))
    const { result } = await player.client.ask({ kind: 'enter' })
    assert.deepEqual([result.kind, result.runId], ['reconnected', runId])
    await player.client.see(({ self }) => self)
  }
  /** Send one request, kill Core and send it again. It has one outcome. */
  async function once(intent) {
    const operationId = randomUUID(), result = await accepted(player.client, intent, operationId)
    await kill()
    assert.deepEqual(await accepted(player.client, intent, operationId), result)
    await player.client.see(({ self }) => self)
    return result
  }
  /** Only what happened since the newest checkpoint may be lost. */
  async function saved() {
    const { tick } = player.client.last()
    await until(async () => (await world.db.collection('simulation_checkpoint_manifests').find({}, { projection: { tick: 1 } }).toArray())
      .some(checkpoint => BigInt(checkpoint.tick) >= BigInt(tick)), 'No checkpoint', 1)
  }
  async function fly(program, targetId) {
    await player.client.see(ship)
    return once({ kind: 'start-flight', program, shipRevision: ship().revision, ...(targetId && { targetId }) })
  }
  const gear = async () => [
    ...((await world.db.collection('wreck_custody').findOne({ _id: wreckId })).stabilizers ?? []).map(({ gear }) => ['wreck', gear.id, gear.remaining]),
    ...Object.values((await world.db.collection('ship_custody').findOne({ shipId })).state.stores).flatMap(({ equipment }) => equipment?.instances ?? []).map(({ id, remaining }) => ['store', id, remaining])]

  const gearId = await makeStabilizer(core, player)
  await walk(own, [0, 4.6])
  await door('close')
  await walk(own, [.9, -3.6])
  await pilot('sit')
  const { seconds } = await fly('takeoff')
  await kill(seconds)
  await until(() => status() === 'orbit', 'orbit')
  await pilot('sit')
  const contact = () => player.client.last().entities.find(entry => entry.contact?.as === 'wreck')
  await until(contact, 'No wreck', 1)
  assert.ok(contact().contact.velocity)
  const meeting = await fly('meeting', contact().id)
  await kill(meeting.seconds)
  await until(() => status() === 'holding' && wreck(), 'holding')
  // It turned freely through every downtime.
  const spin = () => Math.hypot(...wreck().flight.spin ?? [0]) * 180 / Math.PI
  assert.ok(spin() > .8 && spin() < 3.2, String(spin()))
  await core.advance(60)

  await pilot('sit')
  await player.client.see(() => ship() && beside()?.allowed)
  await once({ kind: 'send-stabilizer', gearId, mount: 'aft-port', shipRevision: ship().revision })
  assert.deepEqual(await gear(), [['wreck', gearId, '1000/1']])
  await pilot('sit')
  await pilot('stabilizers-stop')
  await player.client.see(() => beside().program === 'stop')
  await core.advance(10)
  await saved()
  await kill()
  await until(() => ship() && !beside().program, 'stop', 1)
  assert.equal(wreck().flight.spin, undefined)
  const { remaining } = beside().hull[0]
  assert.notEqual(remaining, '1000/1')
  await saved()
  await pilot('sit')
  await once({ kind: 'take-stabilizer', gearId, shipRevision: ship().revision })
  assert.deepEqual(await gear(), [['store', gearId, remaining]])
  assert.equal(wreck().flight.spin, undefined)

  await pilot('sit')
  const docking = await fly('docking')
  await kill(docking.seconds)
  await until(() => status() === 'docked', 'docked')
  assert.equal(wreck().flight.dockedTo, shipId)
  await walk(own, [0, 4.8])
  await door('open')
  await walk(inside, [.7, 4.25])
  await saved()
  await kill()
  assert.equal(entity(player.client, runId).position.frameId, inside)
  assert.deepEqual(place(entity(player.client, runId)).map((value, axis) => Math.abs(value - [.7, 0, 4.25][axis]) < .05), [true, true, true])
  const lying = () => player.client.last().self.loot?.[0]
  await player.client.see(lying)
  const [{ id: moduleId, definitionId }] = lying().gear, take = { lootId: lying().id }
  const revisions = () => ({ lootRevision: lying().revision, carriedRevision: player.client.last().self.cargo.revision })
  assert.deepEqual([lying().items, definitionId], [{ mineral: 30, biomass: 10 }, 'module:temperature:t2'])
  await once({ kind: 'take-loot-gear', ...take, ...revisions(), gearId: moduleId })
  await player.client.see(() => lying() && !lying().gear)
  await once({ kind: 'take-loot', ...take, ...revisions(), itemId: 'mineral', count: 4 })
  await player.client.see(() => lying()?.items.mineral === 26)
  assert.deepEqual(player.client.last().self.cargo.gear.filter(({ id }) => id === moduleId).length, 1)

  await walk(own, [0, 4.8])
  await door('close')
  await walk(own, [.9, -3.6])
  await pilot('sit')
  await saved()
  const parting = await fly('undocking')
  await kill(parting.seconds)
  await until(() => status() === 'holding', 'left')
  assert.deepEqual([wreck().flight.status, wreck().flight.spin, wreck().flight.dockedTo], ['orbit', undefined, undefined])
  // There is still one wreck with one cargo, and nothing was made twice.
  assert.deepEqual([await world.db.collection('wreck_custody').countDocuments(), await world.db.collection('character_loot_outcomes').countDocuments({ wreckId })], [1, 1])
})
