const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { act, beside, inBay, mineral, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { briefLease, connect, database, entryPoint, online, settings, until } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const lying = client => client.last().entities.filter(({ loot }) => loot)
/** What a person drops who leaves the world where they stand. */
async function abandon({ client }) {
  const { result } = await client.ask({ kind: 'leave' })
  return 'loot:' + result.lootId
}
/** A request against the container and load that this client currently sees. */
function take(client, what) {
  const { cargo, loot: [{ id, revision }] } = client.last().self
  return { kind: 'gearId' in what ? 'take-loot-gear' : 'take-loot', lootId: id, lootRevision: revision, ...what, carriedRevision: cargo.revision }
}
const biomass = (count = 1) => ({ itemId: 'biomass', count })
const record = (world, id) => world.db.collection('character_loot_outcomes').findOne({ _id: id.slice('loot:'.length) })
async function enter(...people) {
  for (const { client } of people) await client.ask({ kind: 'enter' })
  for (const { client } of people) await client.see(({ self }) => self?.cargo)
}

test('what a character drops lies there for everyone, shows its contents only in reach and survives a restart', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const [loser, finder] = [await newCharacter(core, await world.account('Loser')), await newCharacter(core, await world.account('Finder'))]
  await prepare(world, loser, await beside(mineral, 1), { mineral: 3, biomass: 2 })
  await prepare(world, finder, await beside(mineral, 2.5))
  await enter(loser, finder)
  const { frame, carried } = await run(world, loser.runId)
  assert.deepEqual(lying(finder.client), [])

  const id = await abandon(loser)
  await finder.client.see(({ self }) => self.loot)
  const [entity, ...others] = lying(finder.client)
  assert.equal(others.length, 0)
  assert.deepEqual([entity.id, entity.kind, entity.revision, entity.position.offsets.map(Number)], [id, 'object', '0', frame.position])
  const { equipment } = carried.inventory
  assert.deepEqual(finder.client.last().self.loot, [{ id, revision: '0', items: { mineral: 3, biomass: 2 }, gear: equipment.instances, grams: 7500 }])

  // Farther away it is still visible, but not what is in it.
  await finder.client.ask({ kind: 'move', x: 1, y: 0 })
  await finder.client.see(({ self }) => !self.loot)
  await finder.client.ask({ kind: 'move', x: 0, y: 0 })
  assert.equal(lying(finder.client).length, 1)

  assert.equal(await core.close(), undefined)
  core = await world.start()
  const back = await core.connect(await finder.account.login())
  await back.ask({ kind: 'enter' })
  await back.see(({ self }) => self)
  assert.deepEqual(lying(back), [entity])
  assert.equal(core.simulation.ready(), true)
})

test('things dropped aboard stay in the ship, out of reach for someone outside it', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const [owner, guest, outsider] = await Promise.all(['Owner', 'Guest', 'Outsider'].map(async name => newCharacter(core, await world.account(name))))
  const { shipId } = owner
  await prepare(world, guest, inBay(shipId, 5), { biomass: 1 })
  await prepare(world, owner, inBay(shipId, 4.5))
  await enter(owner, guest)
  const id = await abandon(guest)
  await owner.client.see(({ self }) => self.loot?.[0].items.biomass === 1)
  assert.equal(lying(owner.client)[0].position.frameId, 'ship:' + shipId)

  // One metre behind the closed door, on the ground.
  const { state: { starter: { landed } } } = await world.collection('ship_custody').findOne({ shipId })
  await prepare(world, outsider, { position: landed.position.map((value, axis) => value + [.7, 0, 6.3][axis]) })
  assert.equal((await act(owner.client, 'close', shipId + ':entry')).status, 'accepted')
  await enter(outsider)
  await outsider.client.see(({ entities }) => entities.some(entity => entity.id === id))
  assert.equal(outsider.client.last().self.loot, undefined)
  assert.equal(core.simulation.ready(), true)
})

test('two players emptying one container share exactly what was in it', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const [loser, first, second] = await Promise.all(['Loser', 'First', 'Second'].map(async name => newCharacter(core, await world.account(name))))
  await prepare(world, loser, await beside(mineral, 2), { biomass: 6 })
  await prepare(world, first, await beside(mineral, 1))
  await prepare(world, second, await beside(mineral, 3))
  await enter(loser, first, second)
  const { carried } = await run(world, loser.runId)
  const id = await abandon(loser)
  const finders = [first, second]
  const got = [0, 0]
  for (let left = 6; left > 0; left--) {
    for (const { client } of finders) await client.see(({ self }) => self.loot?.[0].items.biomass === left)
    // Both ask for the same items at once.
    const answers = await Promise.all(finders.map(({ client }) => client.ask(take(client, biomass()))))
    assert.deepEqual(answers.map(({ status }) => status).sort(), ['accepted', 'rejected'])
    got[answers.findIndex(({ status }) => status === 'accepted')]++
  }
  await first.client.see(({ self }) => self.loot && !self.loot[0].items.biomass)
  const [suit] = carried.inventory.equipment.instances
  const answers = await Promise.all(finders.map(({ client }) => client.ask(take(client, { gearId: suit.id }))))
  assert.deepEqual(answers.map(({ status }) => status).sort(), ['accepted', 'rejected'])
  const winner = finders[answers.findIndex(({ status }) => status === 'accepted')]

  // The empty container is gone for everyone, and its record keeps what it once held.
  for (const { client } of finders) await client.see(({ entities, self }) => !self.loot && !entities.some(({ loot }) => loot))
  const { items, recovery } = await record(world, id)
  assert.deepEqual([items, recovery.status, recovery.revision, recovery.remaining.grams], [{ biomass: 6 }, 'empty', 7, 0])
  for (const [index, { client, runId }] of finders.entries()) {
    const { carried } = await run(world, runId)
    assert.equal(carried.inventory.items.biomass ?? 0, got[index])
    await client.see(({ self }) => self.cargo.revision === String(carried.revision))
    assert.deepEqual(client.last().self.cargo.items, carried.inventory.items)
  }
  // The suit came loose with its module, beside the one the winner wears.
  const gear = winner.client.last().self.cargo.gear
  assert.deepEqual(gear.find(({ id }) => id === suit.id).location, { kind: 'inventory' })
  assert.equal(gear.filter(({ location }) => location.suitId === suit.id).length, 1)

  assert.equal(await core.close(), undefined)
  core = await world.start()
  const back = await core.connect(await winner.account.login())
  await back.ask({ kind: 'enter' })
  await back.see(({ self }) => self?.cargo)
  assert.deepEqual(back.last().self.cargo.gear, gear)
  assert.deepEqual(lying(back), [])
  assert.equal(core.simulation.ready(), true)
})

test('taking loot settles once per request and refuses what is stale, too heavy, incomplete or out of reach', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const [loser, finder] = [await newCharacter(core, await world.account('Loser')), await newCharacter(core, await world.account('Finder'))]
  await prepare(world, loser, await beside(mineral, 1), { mineral: 4, biomass: 3 })
  await prepare(world, finder, await beside(mineral, 2.5), { mineral: 8 })
  await enter(loser, finder)
  const id = await abandon(loser)
  const { client, runId } = finder
  await client.see(({ self }) => self.loot)
  const { loot: [{ gear }], cargo } = client.last().self
  const suit = gear.find(({ definitionId }) => definitionId === 'suit:basic'), module = gear.find(({ location }) => location.kind === 'installed')
  const one = take(client, biomass())
  for (const request of [take(client, { itemId: 'mineral', count: 3 }), take(client, { itemId: 'mineral', count: 5 }), take(client, { itemId: 'unknown', count: 1 }),
    take(client, { gearId: suit.id }), take(client, { gearId: module.id }), take(client, { gearId: 'gear:0:other' }),
    { ...one, lootRevision: '1' }, { ...one, carriedRevision: '9' }, { ...one, lootId: 'loot:other' }, { ...one, lootId: 'x' }]) {
    assert.equal((await client.ask(request)).status, 'rejected', JSON.stringify(request))
  }
  // No refusal changes anything or stops the world.
  assert.equal(core.simulation.ready(), true)
  assert.equal((await record(world, id)).recovery, undefined)
  assert.equal((await run(world, runId)).carried.revision, Number(cargo.revision))

  const taken = await client.ask(one, 'take-1')
  assert.deepEqual([taken.status, taken.result], ['accepted', { kind: 'loot-taken', lootId: id, itemId: 'biomass', count: 1, lootRevision: '1', carriedRevision: '1' }])
  assert.deepEqual((await client.ask(one, 'take-1')).result, taken.result)
  assert.equal((await client.ask({ ...one, count: 2 }, 'take-1')).status, 'rejected')
  await client.see(({ self }) => self.loot[0].items.biomass === 2 && self.cargo.items.biomass === 1)

  const far = take(client, biomass())
  await client.ask({ kind: 'move', x: 1, y: 0 })
  await client.see(({ self }) => !self.loot)
  await client.ask({ kind: 'move', x: 0, y: 0 })
  assert.equal((await client.ask(far)).status, 'rejected')
  assert.deepEqual((await run(world, runId)).carried.inventory.items, { mineral: 8, biomass: 1 })
  assert.equal(core.simulation.ready(), true)
})

test('loot disappears when its lifetime by grade is over, counted from the drop, and not while someone is near', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const [first, second, finder] = await Promise.all(['First', 'Second', 'Finder'].map(async name => newCharacter(core, await world.account(name))))
  await prepare(world, first, await beside(mineral, 1), { mineral: 3 })
  await prepare(world, second, await beside(mineral, 2.4), { biomass: 2 })
  await prepare(world, finder, await beside(mineral, 3.6))
  await enter(first, second, finder)
  // Both drops hold a suit with its module, which makes them uncommon. Without the suit only common things are left.
  const [plain, geared] = [await abandon(first), await abandon(second)]
  await finder.client.see(({ self }) => self.loot?.length === 1)
  await finder.client.ask({ kind: 'move', x: -1, y: 0 })
  await finder.client.see(({ self }) => self.loot?.length === 2)
  await finder.client.ask({ kind: 'move', x: 0, y: 0 })
  const { self: { loot, cargo } } = finder.client.last()
  const target = loot.find(({ id }) => id === plain), suit = target.gear.find(({ definitionId }) => definitionId === 'suit:basic')
  assert.equal((await finder.client.ask({ kind: 'take-loot-gear', lootId: plain, lootRevision: target.revision, gearId: suit.id, carriedRevision: cargo.revision })).status, 'accepted')
  const { recovery: { valuation }, tick: { tick: droppedAt } } = await record(world, plain)
  assert.deepEqual([valuation.grade, BigInt(valuation.expiresAtTick) - BigInt(droppedAt)], ['common', 86_400n * 60n])

  // A day later, someone who stands there still finds it. It goes once they are gone.
  const restart = async seconds => {
    assert.equal(await core.close(), undefined)
    world.skip(seconds)
    core = await world.start()
    finder.client = await core.connect(await finder.account.login())
    await enter(finder)
  }
  await restart(86_400 - 45)
  await world.elapse(core, 60)
  assert.deepEqual(lying(finder.client).map(({ id }) => id).sort(), [plain, geared].sort())
  await abandon(finder)
  await until(async () => (await record(world, plain)).recovery.status === 'expired')
  const { recovery } = await record(world, plain)
  assert.deepEqual([recovery.expiry.contents.items, recovery.remaining.grams], [{ mineral: 3 }, 0])
  assert.equal((await record(world, geared)).recovery, undefined)

  await restart(0)
  assert.deepEqual(lying(finder.client).map(({ id }) => id).includes(plain), false)
  assert.ok(lying(finder.client).some(({ id }) => id === geared))
  assert.equal(await world.collection('character_operation_receipts').countDocuments({ 'command.operationId': 'expire:' + plain }), 1)
  assert.equal(core.simulation.ready(), true)
})

test('killing Core while someone takes loot never loses or repeats an item', { timeout: 120_000 }, async t => {
  const env = await database(t)
  const { port, start } = await entryPoint(env, { simulation: { ...settings.simulation, ...briefLease } })
  const core = { connect: token => connect(`ws://127.0.0.1:${port}${gameplayPath}`, token) }
  let process = await start()
  const [loser, finder] = [await newCharacter(core, await env.account('Loser')), await newCharacter(core, await env.account('Finder'))]
  await prepare(env, loser, await beside(mineral, 1), { biomass: 12 })
  await prepare(env, finder, await beside(mineral, 2.5))
  await enter(loser)
  const id = await abandon(loser)
  let taken = 0, unanswered
  for (const moment of ['sent', 'settling', 'committed', null]) {
    assert.ok(['admitted', 'reconnected'].includes((await finder.client.ask({ kind: 'enter' })).result.kind))
    const { client } = finder
    if (unanswered) {
      const { intent, operationId } = unanswered
      const answer = await client.ask(intent, operationId)
      assert.equal(answer.status, 'accepted')
      assert.equal(answer.result.lootRevision, String(++taken))
      assert.deepEqual((await client.ask(intent, operationId)).result, answer.result)
    }
    await client.see(({ self }) => self?.cargo?.revision === String(taken) && self.loot?.[0].revision === String(taken))
    const { cargo, loot: [pile] } = client.last().self
    assert.deepEqual([cargo.items.biomass ?? 0, pile.items.biomass], [taken, 12 - taken])
    const { recovery } = await record(env, id)
    assert.deepEqual([(await run(env, finder.runId)).carried.inventory.items.biomass ?? 0, recovery?.remaining.items.biomass ?? 12], [taken, 12 - taken])
    if (!moment) break
    assert.equal((await client.ask(take(client, biomass()))).status, 'accepted')
    taken++
    await client.see(({ self }) => self.loot[0].revision === String(taken) && self.cargo.revision === String(taken))
    unanswered = { intent: take(client, biomass()), operationId: randomUUID() }
    void client.ask(unanswered.intent, unanswered.operationId).catch(() => {})
    if (moment === 'settling') await delay(15)
    if (moment === 'committed') await until(async () => (await run(env, finder.runId)).carried.revision > taken)
    assert.ok(process.child.kill('SIGKILL'))
    await process.exited
    await client.closed
    await env.endAbandonedTransactions()
    await until(async () => (await env.db.collection('simulation_metadata').findOne({ _id: 'universe' })).expiresAt < new Date())
    process = await start()
    finder.client = await until(async () => core.connect(await finder.account.login()).catch(() => null))
  }
  assert.equal(taken, 6)
})
