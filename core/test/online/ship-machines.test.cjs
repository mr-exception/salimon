const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, atMachine, inBay, machine, move, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { online, rewriteCheckpoint } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const shipOf = (world, shipId) => world.collection('ship_custody').findOne({ shipId })

test('a player loads and takes Core fuel, and the ship is charged with exactly the converted energy', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const owner = await newCharacter(core, await world.account('Stoker'))
  const stranger = await newCharacter(core, await world.account('Stranger'))
  const { client, runId, shipId } = owner
  await prepare(world, owner, atMachine(shipId, 'core'), { mineral: 3, biomass: 1 })
  await prepare(world, stranger, { ...atMachine(shipId, 'core'), position: [.4, 0, 3] }, { mineral: 1 })
  for (const person of [owner, stranger]) await person.client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.ship)
  assert.deepEqual(client.last().self.ship, { id: shipId, revision: '0', chargeJ: 500_000, capacityJ: 2_000_000, fuel: Array(5).fill(null) })
  const at = revision => client.see(({ self: { cargo, ship } }) => cargo.revision === revision && ship.revision === revision)

  const first = machine(client, 'load-fuel', { slot: 0, itemId: 'mineral' })
  const loaded = await client.ask(first, 'load')
  assert.deepEqual([loaded.status, loaded.result], ['accepted', { kind: 'load-fuel', shipId, carriedRevision: '1', shipRevision: '1' }])
  await at('1')
  assert.deepEqual((await client.ask(first, 'load')).result, loaded.result)
  assert.equal((await client.ask({ ...first, slot: 1 }, 'load')).status, 'rejected')
  assert.equal((await client.ask(machine(client, 'load-fuel', { slot: 3, itemId: 'biomass' }))).status, 'accepted')
  await at('2')
  assert.deepEqual(client.last().self.cargo.items, { mineral: 2 })
  assert.equal(client.last().self.ship.fuel[3].remaining, 1)
  for (const request of [first, machine(client, 'load-fuel', { slot: 0, itemId: 'mineral' }), machine(client, 'load-fuel', { slot: 9, itemId: 'mineral' }),
    machine(client, 'load-fuel', { slot: 1, itemId: 'polymer' }), machine(client, 'load-fuel', { slot: 1, itemId: 'biomass' }),
    // The item being converted stays until it is spent.
    machine(client, 'take-fuel', { slot: 0 }), machine(client, 'take-fuel', { slot: 1 })]) {
    assert.equal((await client.ask(request)).status, 'rejected', JSON.stringify(request))
  }
  // Someone aboard without permission sees no panel and moves no fuel.
  assert.equal(stranger.client.last().self.ship, undefined)
  assert.equal((await stranger.client.ask({ ...machine(client, 'take-fuel', { slot: 3 }), carriedRevision: '0' })).status, 'rejected')

  // Two requests that saw the same Core cannot both settle.
  const race = await Promise.all([1, 2].map(slot => client.ask(machine(client, 'load-fuel', { slot, itemId: 'mineral' }))))
  assert.deepEqual(race.map(({ status }) => status).sort(), ['accepted', 'rejected'])
  await at('3')
  assert.equal((await client.ask(machine(client, 'take-fuel', { slot: 3 }))).status, 'accepted')
  await at('4')
  assert.deepEqual(client.last().self.cargo.items, { mineral: 1, biomass: 1 })
  assert.equal(core.simulation.ready(), true)

  const spent = ({ fuel }) => fuel.filter(Boolean).reduce((total, { remaining }) => total + 500_000 * remaining, 0)
  const exact = ({ self: { ship } }, items) => assert.ok(Math.abs(500_000 + 500_000 * items - spent(ship) - ship.chargeJ) <= 1, JSON.stringify(ship))
  exact(client.last(), 2)
  await world.elapse(core, 60)
  await client.see(({ self }) => self.ship.fuel.filter(Boolean).length === 1)
  exact(client.last(), 2)

  // Conversion since the last commit survives an orderly restart, and downtime adds none.
  const before = client.last().self.ship.chargeJ
  assert.equal(await core.close(), undefined)
  const next = await world.start()
  const back = await next.connect(await owner.account.login())
  await back.ask({ kind: 'enter' })
  await back.see(({ self }) => self?.ship)
  exact(back.last(), 2)
  assert.ok(back.last().self.ship.chargeJ >= before)
  await world.elapse(next, 60)
  await back.see(({ self }) => !self.ship.fuel.some(Boolean))
  assert.equal(back.last().self.ship.chargeJ, 1_500_000)
  // Continuous work writes nothing. The next request commits it.
  assert.deepEqual((await shipOf(world, shipId)).revision, 4)
  assert.equal((await back.ask(machine(back, 'load-fuel', { slot: 4, itemId: 'biomass' }))).status, 'accepted')
  const { state } = await shipOf(world, shipId)
  assert.equal(state.funding.power.freeQ, 90_000_000)
  assert.deepEqual(state.funding.fuel.converted, { mineral: 2 })
  assert.deepEqual((await run(world, runId)).carried.inventory.items, { mineral: 1 })

  // Out of reach the panel stays visible, but fuel does not move.
  await back.ask({ kind: 'move', x: -1, y: 0 })
  await back.see(({ entities }) => Number(entities.find(({ id }) => id === runId).position.offsets[0]) < -.2)
  await back.ask({ kind: 'move', x: 0, y: 0 })
  assert.equal((await back.ask(machine(back, 'load-fuel', { slot: 1, itemId: 'mineral' }))).status, 'rejected')
})

test('storage transfers and Core requests see each other through the ship revision', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const owner = await newCharacter(core, await world.account('Loader'))
  const { client, shipId } = owner
  // Between the Core and the storage, within reach of both.
  await prepare(world, owner, inBay(shipId, 3), { mineral: 2 })
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.ship && self.storage)
  const [store, load] = [move(client, 'store'), machine(client, 'load-fuel', { slot: 0, itemId: 'mineral' })]
  const answers = await Promise.all([client.ask(store), client.ask(load)])
  assert.deepEqual(answers.map(({ status }) => status).sort(), ['accepted', 'rejected'])
  await client.see(({ self: { ship, storage } }) => ship.revision === '1' && storage[0].revision === '1')
  assert.equal((await client.ask(answers[0].status === 'accepted' ? machine(client, 'load-fuel', { slot: 0, itemId: 'mineral' })
    : move(client, 'store'))).status, 'accepted')
  await client.see(({ self: { storage } }) => storage[0].revision === '2')
  const { self } = client.last()
  assert.deepEqual([self.cargo.items, self.storage[0].items, self.ship.fuel[0].itemId], [{}, { mineral: 1 }, 'mineral'])
})

test('a checkpoint from before live machines starts them from the committed ship', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const account = await world.account('Settler')
  const owner = await newCharacter(core, account)
  const { shipId } = owner
  await prepare(world, owner, { ...atMachine(shipId, 'core'), position: [.9, 0, -3.6] })
  assert.equal(await core.close(), undefined)
  // That Scout also has no bench yet, and here no energy.
  await world.collection('ship_custody').updateOne({ shipId }, { $set: { 'state.funding.power.freeQ': 0 }, $unset: { 'state.bench': 1 } })
  await rewriteCheckpoint(world, { edit: chunks => chunks.map(chunk => chunk.kind !== 'scheduler' ? chunk
    : { ...chunk, payload: Buffer.from(JSON.stringify({ version: 1, entries: [] })).toString('base64') }) })
  const client = await (await world.start()).connect(await account.login())
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.ship?.chargeJ === 0)
  assert.equal((await act(client, 'sit', shipId + ':cockpit')).status, 'rejected')
})
