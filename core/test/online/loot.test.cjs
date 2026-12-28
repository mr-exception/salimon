const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { act, beside, inBay, mineral, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { briefLease, connect, database, entryPoint, notInOrbit, online, settings, until } = require('./fixture.cjs')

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
/** Put something down, against the load that this client currently sees. */
const drop = ({ client }, what) => client.ask({ kind: 'gearId' in what ? 'drop-gear' : 'drop-items', ...what, carriedRevision: client.last().self.cargo.revision })
const piles = client => (client.last().self.loot ?? []).map(({ items, grams }) => ({ items, grams }))
/** What a container shows about its end, counted from its record. */
async function lifetime(world, id, grade, days) {
  const { tick: { tick } } = await record(world, id)
  return { grade, expiresAtTick: String(BigInt(tick) + BigInt(days * 86_400 * 60)) }
}
const shown = (client, id) => { const { grade, expiresAtTick } = client.last().self.loot.find(pile => pile.id === id); return { grade, expiresAtTick } }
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
  assert.deepEqual(finder.client.last().self.loot, [{ id, revision: '0', items: { mineral: 3, biomass: 2 }, gear: equipment.instances, grams: 7500, ...await lifetime(world, id, 'uncommon', 7) }])
  // From afar nobody learns what it is worth.
  assert.deepEqual(Object.keys(entity).sort(), ['id', 'kind', 'loot', 'position', 'revision'])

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

test('a player drops items and loose gear on purpose, and someone else takes them', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const [giver, finder] = [await newCharacter(core, await world.account('Giver')), await newCharacter(core, await world.account('Finder'))]
  await prepare(world, giver, await beside(mineral, 1), { mineral: 5, biomass: 2 })
  await prepare(world, finder, await beside(mineral, 2.5))
  const { carried: { inventory: { equipment } } } = await run(world, giver.runId)
  const [worn] = equipment.instances, spare = { id: 'gear:0:spare', definitionId: 'suit:basic', remaining: '900/1', location: { kind: 'inventory' } }
  const inside = { id: 'gear:0:inside', definitionId: 'module:poison:t1', remaining: '800/1', location: { kind: 'installed', suitId: spare.id, slot: 0 } }
  await world.db.collection('characters').updateOne({ _id: giver.runId }, { $set: { 'carried.inventory.equipment.instances': [...equipment.instances, spare, inside] } })
  await enter(giver, finder)
  const { frame } = await run(world, giver.runId)
  const before = giver.client.last().self.cargo

  // Nothing that is worn, missing or stale can be dropped, and no refusal changes anything.
  for (const [what, extra] of [[{ itemId: 'mineral', count: 6 }], [{ itemId: 'unknown', count: 1 }], [{ gearId: worn.id }], [{ gearId: inside.id }], [{ gearId: 'gear:0:other' }],
    [{ itemId: 'mineral', count: 1 }, { carriedRevision: '9' }]]) {
    const { cargo } = giver.client.last().self
    const request = { kind: 'gearId' in what ? 'drop-gear' : 'drop-items', ...what, carriedRevision: cargo.revision, ...extra }
    assert.equal((await giver.client.ask(request)).status, 'rejected', JSON.stringify(request))
  }
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 0)
  assert.equal((await run(world, giver.runId)).carried.revision, Number(before.revision))
  assert.equal(core.simulation.ready(), true)

  const request = { kind: 'drop-items', itemId: 'mineral', count: 3, carriedRevision: before.revision }
  const { status, result } = await giver.client.ask(request, 'drop-1')
  assert.deepEqual([status, result], ['accepted', { kind: 'dropped', itemId: 'mineral', count: 3, lootId: result.lootId, carriedRevision: String(Number(before.revision) + 1) }])
  assert.deepEqual((await giver.client.ask(request, 'drop-1')).result, result)
  await giver.client.see(({ self }) => self.loot && self.cargo.items.mineral === 2)
  assert.equal(giver.client.last().self.cargo.grams, before.grams - 3000)
  const row = await record(world, result.lootId)
  assert.deepEqual([row.reason, row.runId, row.frame.position], ['dropped', giver.runId, frame.position])

  // The suit takes its module along.
  assert.equal((await drop(giver, { gearId: spare.id })).status, 'accepted')
  await finder.client.see(({ self }) => self.loot?.length === 2)
  const pile = finder.client.last().self.loot.find(({ gear }) => gear), minerals = finder.client.last().self.loot.find(({ id }) => id === result.lootId)
  assert.deepEqual([minerals.items, minerals.grams, pile.items, pile.gear], [{ mineral: 3 }, 3000, {}, [spare, inside]])
  const taken = await finder.client.ask({ kind: 'take-loot', lootId: minerals.id, lootRevision: '0', itemId: 'mineral', count: 3, carriedRevision: finder.client.last().self.cargo.revision })
  assert.equal(taken.status, 'accepted')
  await finder.client.see(({ self }) => self.loot?.length === 1 && self.cargo.items.mineral === 3)

  assert.equal(await core.close(), undefined)
  core = await world.start()
  giver.client = await core.connect(await giver.account.login())
  await enter(giver)
  assert.deepEqual(lying(giver.client).map(({ id }) => id), [pile.id])
  assert.deepEqual(giver.client.last().self.cargo.items, { mineral: 2, biomass: 2 })
  assert.deepEqual(giver.client.last().self.cargo.gear, equipment.instances)
  assert.equal((await record(world, minerals.id)).recovery.status, 'empty')
  // Asked again after the restart, the first drop still reports its outcome and drops nothing more.
  assert.deepEqual((await giver.client.ask(request, 'drop-1')).result, result)
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 2)
  assert.equal(core.simulation.ready(), true)
})

test('a drop aboard stays on the deck, needs a standing character, and one person sees at most 64 containers', options, async t => {
  const world = await online(t)
  const core = await world.start(), owner = await newCharacter(core, await world.account('Owner')), { shipId } = owner
  await prepare(world, owner, inBay(shipId, 4.5), { biomass: 4 })
  const plan = async () => (await owner.client.ask({ kind: 'forecast-flight', program: 'takeoff' })).result.energyJ
  await enter(owner)
  assert.equal((await act(owner.client, 'close', shipId + ':entry')).status, 'accepted')
  await owner.client.ask({ kind: 'walk-to', frameId: 'ship:' + shipId, x: .9, y: -3.6 })
  await owner.client.see(({ self }) => self.route === 'arrived')
  assert.equal((await act(owner.client, 'sit', shipId + ':cockpit')).status, 'accepted')
  const light = await plan()
  await owner.client.see(({ entities }) => entities.some(({ posture }) => posture === 'seated'))
  assert.equal((await drop(owner, biomass())).status, 'rejected')
  assert.equal((await act(owner.client, 'stand', shipId + ':cockpit')).status, 'accepted')
  assert.equal((await drop(owner, biomass())).status, 'accepted')
  await owner.client.see(({ self }) => self.loot)
  assert.equal(lying(owner.client)[0].position.frameId, 'ship:' + shipId)
  assert.deepEqual(piles(owner.client), [{ items: { biomass: 1 }, grams: 500 }])
  // What lies there flies along.
  assert.equal((await act(owner.client, 'sit', shipId + ':cockpit')).status, 'accepted')
  assert.ok(await plan() > light)

  // The rest of the deck is crowded by earlier drops.
  const { _id, ...one } = await record(world, lying(owner.client)[0].id)
  assert.equal(await core.close(), undefined)
  await world.collection('character_loot_outcomes').insertMany(Array.from({ length: 70 }, (_, index) => ({ ...one, _id: 'crowd-' + index })))
  const again = await world.start()
  owner.client = await again.connect(await owner.account.login())
  await enter(owner)
  assert.deepEqual([lying(owner.client).length, owner.client.last().self.loot.length], [64, 64])
  assert.equal(again.simulation.ready(), true)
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

  await finder.client.see(({ self }) => self.loot.find(({ id }) => id === plain).revision !== target.revision)
  const ends = { [plain]: await lifetime(world, plain, 'common', 1), [geared]: await lifetime(world, geared, 'uncommon', 7) }
  for (const id of [plain, geared]) assert.deepEqual(shown(finder.client, id), ends[id])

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
  // Neither the restart nor the end of its time changed what it says, and the end lies behind now.
  assert.deepEqual(shown(finder.client, plain), ends[plain])
  await finder.client.see(({ self }) => self.loot && BigInt(finder.client.last().tick) > BigInt(ends[plain].expiresAtTick))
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

test('killing Core while someone drops things never loses or repeats an item', { timeout: 120_000 }, async t => {
  const env = await database(t)
  const { port, start } = await entryPoint(env, { simulation: { ...settings.simulation, ...briefLease } })
  const core = { connect: token => connect(`ws://127.0.0.1:${port}${gameplayPath}`, token) }
  let process = await start()
  const giver = await newCharacter(core, await env.account('Giver'))
  await prepare(env, giver, await beside(mineral, 1), { biomass: 6 })
  const rows = () => env.db.collection('character_loot_outcomes').find({ runId: giver.runId }).toArray()
  let dropped = 0, unanswered
  for (const moment of ['sent', 'settling', 'committed', null]) {
    assert.ok(['admitted', 'reconnected'].includes((await giver.client.ask({ kind: 'enter' })).result.kind))
    const { client } = giver
    if (unanswered) {
      const { intent, operationId } = unanswered, answer = await client.ask(intent, operationId)
      assert.equal(answer.status, 'accepted')
      dropped++
      assert.deepEqual((await client.ask(intent, operationId)).result, answer.result)
    }
    await client.see(({ self }) => self?.cargo?.revision === String(dropped) && (self.loot?.length ?? 0) === dropped)
    assert.equal(client.last().self.cargo.items.biomass, 6 - dropped)
    assert.equal((await rows()).length, dropped)
    if (!moment) break
    unanswered = { intent: { kind: 'drop-items', ...biomass(), carriedRevision: String(dropped) }, operationId: randomUUID() }
    void client.ask(unanswered.intent, unanswered.operationId).catch(() => {})
    if (moment === 'settling') await delay(15)
    if (moment === 'committed') await until(async () => (await run(env, giver.runId)).carried.revision > dropped)
    assert.ok(process.child.kill('SIGKILL'))
    await process.exited
    await client.closed
    await env.endAbandonedTransactions()
    await until(async () => (await env.db.collection('simulation_metadata').findOne({ _id: 'universe' })).expiresAt < new Date())
    process = await start()
    giver.client = await until(async () => core.connect(await giver.account.login()).catch(() => null))
  }
  assert.equal(dropped, 3)
})
