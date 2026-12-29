const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { act, inBay, move, newCharacter, prepare, run, walkRoute } = require('./cargo-fixture.cjs')
const { editEntries, online, rewriteCheckpoint, until } = require('./fixture.cjs')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { openGround } = require('../../dist/world/ground')

const lying = client => client.last().entities.filter(({ loot }) => loot)
const inside = (client, wreckId) => client.last().entities.filter(({ position }) => position.frameId === 'wreck:' + wreckId).map(({ id }) => id)
const total = containers => containers.reduce((sum, { items }) => {
  for (const [id, count] of Object.entries(items)) sum[id] = (sum[id] ?? 0) + count
  return sum
}, {})

test('two people board a wreck, share exactly what it holds and leave again, also across a restart', { timeout: 120_000 }, async t => {
  const world = await online(t), { source: { terrain } } = await openStarterCatalog()
  const ground = openGround({ radiusM: terrain.radiusM, zoneLimitM: 79.99, outerLimitM: 600 })
  const site = terrain.groundM([.6, .64, -.48]), chart = ground.chartAt(site), [x, y] = ground.pointOn(chart, site)
  /** A place on the ground around the wreck, in its own axes. */
  const around = ([dx, dy]) => terrain.groundM(ground.directionOf(chart, [x + dx, y + dy]))
  let core = await world.start()
  const [pilot, first, second] = await Promise.all(['Pilot', 'First', 'Second'].map(async name => newCharacter(core, await world.account(name))))
  const finders = [first, second], { shipId } = pilot
  await prepare(world, pilot, inBay(shipId), { mineral: 6, biomass: 4 })
  await prepare(world, first, { position: around([1, 9]) })
  await prepare(world, second, { position: around([-1, 9]) })
  const enter = async person => {
    person.client = await core.connect(await person.account.login())
    await person.client.ask({ kind: 'enter' })
    await person.client.see(({ self }) => self?.cargo)
  }
  const restart = async edit => {
    assert.equal(await core.close(), undefined)
    if (edit) await rewriteCheckpoint(world, { edit })
    core = await world.start()
  }
  await enter(pilot)
  await pilot.client.see(({ self }) => self.storage)
  assert.equal((await pilot.client.ask(move(pilot.client, 'store', 4))).status, 'accepted')
  await restart(chunks => editEntries('characters', ([avatar]) => { avatar.frame.position = [.9, 0, -3.6] })(
    editEntries('ships', ships => { for (const ship of ships) ship.door = 'closed' })(chunks)))
  await enter(pilot)
  assert.equal((await act(pilot.client, 'sit', shipId + ':cockpit')).status, 'accepted')
  const takeoff = { kind: 'start-flight', program: 'takeoff', shipRevision: pilot.client.last().self.ship.revision }
  assert.equal((await pilot.client.ask(takeoff)).status, 'accepted')
  // Let the ship fall from 500 m above the place where the finders wait.
  await restart(editEntries('ships', ships => {
    const { flight } = ships.find(ship => ship.shipId === shipId)
    delete flight.program
    Object.assign(flight.motion, { positionM: site.map(value => value * (1 + 500 / terrain.radiusM)), velocityMps: [0, 0, 0] })
  }))
  for (const person of finders) await enter(person)
  await world.elapse(core, 20)
  await first.client.see(({ entities }) => entities.some(({ wreck }) => wreck))
  const wreck = first.client.last().entities.find(entity => entity.wreck), wreckId = wreck.id
  // The live crash shows what the wreck holds at once. What is in it stays private until someone is inside.
  const records = await world.collection('character_loot_outcomes').find({ 'frame.kind': 'wreck-local', 'frame.supportId': wreckId }).toArray()
  assert.deepEqual(total(records), { mineral: 6, biomass: 4 })
  assert.deepEqual(inside(first.client, wreckId).sort(), records.map(({ _id }) => 'loot:' + _id).sort())
  assert.equal(first.client.last().self.loot, undefined)
  assert.equal(first.client.last().self.wreck, undefined)

  const walk = async ({ client }, frameId, spot, route = 'arrived') => assert.equal(await walkRoute(client, frameId, spot), route)
  // Standing close outside the hull reaches nothing.
  await walk(first, 'planet:starter-s000007:' + chart.id, [x + 3.4, y + 4.25])
  assert.equal(first.client.last().self.loot, undefined)
  await walk(second, 'wreck:' + wreckId, [.6, 3.2])
  await walk(first, 'wreck:' + wreckId, [.6, 4.6])
  for (const { client, runId } of finders) {
    await client.see(({ self }) => self.loot)
    assert.ok(inside(client, wreckId).includes(runId))
    // The wreck and its contents share one grade and end.
    const { loot, wreck } = client.last().self
    assert.deepEqual([wreck.id, wreck.grade], [wreckId, 'uncommon'])
    assert.ok(loot.every(({ grade, expiresAtTick }) => grade === wreck.grade && expiresAtTick === wreck.expiresAtTick))
    // The hull is open, so the weather outside acts on the people in it.
    assert.equal(client.last().self.climate.radiation, 1)
    assert.equal(client.last().self.ship, undefined)
  }
  await world.elapse(core, 5)
  await first.client.see(({ self }) => self.exposure?.radiation > 4)

  // Both ask for the last of the same items at once, and exactly one gets them.
  const store = client => client.last().self.loot.find(({ items }) => items.mineral === 4)
  const take = ({ client }, itemId, count, container = store(client)) => ({ kind: 'take-loot', lootId: container.id, lootRevision: container.revision,
    itemId, count, carriedRevision: client.last().self.cargo.revision })
  const lootId = store(first.client).id, wanted = finders.map(person => take(person, 'mineral', 4)), key = randomUUID()
  const answers = await Promise.all(finders.map(({ client }, index) => client.ask(wanted[index], index ? undefined : key)))
  assert.deepEqual(answers.map(({ status }) => status).sort(), ['accepted', 'rejected'])
  const winner = answers.findIndex(({ status }) => status === 'accepted'), other = finders[1 - winner]
  await other.client.see(({ self }) => !self.loot?.some(({ id }) => id === lootId))
  const { frame } = await run(world, finders[winner].runId)
  assert.deepEqual([frame.kind, frame.supportId], ['wreck-local', wreckId])

  // What someone puts down in the wreck belongs to it.
  const { client: holder } = finders[winner]
  await holder.see(({ self }) => self.cargo.items.mineral === 4)
  const put = (await holder.ask({ kind: 'drop-items', itemId: 'mineral', count: 1, carriedRevision: holder.last().self.cargo.revision })).result
  await other.client.see(({ entities }) => entities.some(({ id }) => id === put.lootId))
  assert.ok(inside(other.client, wreckId).includes(put.lootId))

  // A restart keeps both people and the rest of the things in the wreck. A repeated request changes nothing.
  const kept = lying(other.client).map(({ id, revision, position }) => ({ id, revision, position }))
  await restart()
  for (const person of finders) await enter(person)
  if (winner === 0) assert.equal((await first.client.ask(wanted[0], key)).status, 'accepted')
  assert.deepEqual(lying(other.client).map(({ id, revision, position }) => ({ id, revision, position })), kept)
  for (const { client, runId } of finders) assert.ok(inside(client, wreckId).includes(runId))
  const { result: { lootId: dropped } } = await finders[winner].client.ask({ kind: 'leave' })
  await other.client.see(({ entities }) => entities.some(({ id }) => id === 'loot:' + dropped))
  assert.ok(inside(other.client, wreckId).includes('loot:' + dropped))

  const ending = other.client.last().self.wreck.expiresAtTick
  await walk(other, 'planet:starter-s000007:' + chart.id, [x, y + 9])
  assert.equal(other.client.last().entities.find(({ id }) => id === other.runId).position.frameId, 'planet:starter-s000007')
  const left = await world.collection('character_loot_outcomes').find({ 'frame.supportId': wreckId }).toArray()
  assert.deepEqual(total(left.map(({ recovery, items }) => recovery?.remaining ?? { items })), { mineral: 6, biomass: 4 })

  // The wreck and what is in it are uncommon and rest there for 7 days.
  const custody = world.collection('wreck_custody'), { tick: { tick: createdAt } } = await custody.findOne({ _id: wreckId })
  assert.equal(ending, String(BigInt(createdAt) + 7n * 86_400n * 60n))
  /** Restart so many seconds before the lifetime is over. */
  const place = async left => {
    assert.equal(await core.close(), undefined)
    const { tick } = await world.collection('simulation_checkpoint_manifests').findOne({}, { sort: { tick: -1 }, collation: { locale: 'en', numericOrdering: true } })
    world.skip(Math.max(0, 7 * 86_400 - Math.floor(Number(BigInt(tick) - BigInt(createdAt)) / 60) - left))
    core = await world.start()
  }
  await place(3600)
  await enter(other)
  await world.elapse(core, 5)
  assert.ok(other.client.last().entities.some(({ wreck }) => wreck))
  // Someone near keeps it as long as they stay.
  await place(15)
  await enter(other)
  await world.elapse(core, 30)
  assert.ok(other.client.last().entities.some(({ wreck }) => wreck))
  assert.equal((await custody.findOne({ _id: wreckId })).expiry, undefined)
  await walk(other, 'wreck:' + wreckId, [.6, 4.6])
  // Nobody is connected after a restart. Whoever was in the wreck then stands on the ground.
  await place(0)
  await until(async () => (await custody.findOne({ _id: wreckId })).expiry)
  await enter(other)
  await other.client.see(({ entities }) => !entities.some(({ wreck }) => wreck))
  const own = other.client.last().entities.find(({ id }) => id === other.runId)
  assert.equal(own.position.frameId, 'planet:starter-s000007')
  assert.ok(Math.hypot(...around([.6, 4.6]).map((value, axis) => value - Number(own.position.offsets[axis]))) < .02)
  assert.deepEqual(lying(other.client), [])
  const ended = await world.collection('character_loot_outcomes').find({ 'frame.supportId': wreckId }).toArray()
  assert.deepEqual([...new Set(ended.map(({ recovery }) => recovery.status))].filter(status => status !== 'empty'), ['expired'])
  // The records keep everything that was in it.
  assert.deepEqual(total(ended.flatMap(({ recovery: { expiry } }) => expiry ? [expiry.contents] : [])), { mineral: 6, biomass: 4 })
  assert.equal((await custody.findOne({ _id: wreckId })).expiry.valuation.grade, 'uncommon')
  await restart()
  await enter(other)
  assert.equal(core.simulation.ready(), true)
})
