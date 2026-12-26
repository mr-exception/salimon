const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, atMachine, drawnBetween, inBay, itemJ, machine, move, newCharacter, prepare, reserveJ, run, systemsJ } = require('./cargo-fixture.cjs')
const { online, rewriteCheckpoint } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const unworn = { condition: 1000, maximum: 1000, status: 'normal', levels: {} }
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
  const opening = client.last()
  const { chargeJ, ...shown } = opening.self.ship
  assert.deepEqual(shown, { id: shipId, revision: '0', capacityJ: 60_000_000_000, fuel: Array(5).fill(null), stock: {}, fabricator: {}, bench: {},
    modules: { core: unworn, thruster: unworn, storage: { levels: {} }, pod: unworn }, docking: 'refused', stabilizers: { allowed: false, stored: [], hull: [] } })
  assert.ok(systemsJ(opening) > 0 && systemsJ(opening) <= drawnBetween({ tick: '0' }, opening) + 1, String(chargeJ))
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

  const spent = ({ fuel }) => fuel.filter(Boolean).reduce((total, { remaining }) => total + itemJ.mineral * remaining, 0)
  /** Between two snapshots of one run, everything is accounted for to the joule. */
  const drawn = snapshot => systemsJ(snapshot, itemJ.mineral * 2 - spent(snapshot.self.ship))
  const exact = (before, after) => assert.ok(Math.abs(drawn(after) - drawn(before) - drawnBetween(before, after)) <= 2, JSON.stringify(after.self.ship))
  const loadedBoth = client.last()
  assert.ok(Math.abs(drawn(loadedBoth) - systemsJ(opening) - drawnBetween(opening, loadedBoth)) <= 2)
  await world.elapse(core, 30)
  await client.see(({ self }) => self.ship.fuel.filter(Boolean).length === 1)
  exact(loadedBoth, client.last())

  // Conversion since the last commit survives an orderly restart, and downtime adds none.
  const before = client.last()
  assert.equal(await core.close(), undefined)
  const next = await world.start()
  const back = await next.connect(await owner.account.login())
  await back.ask({ kind: 'enter' })
  await back.see(({ self }) => self?.ship)
  const resumed = back.last()
  assert.ok(resumed.self.ship.chargeJ >= before.self.ship.chargeJ)
  assert.ok(drawn(resumed) >= drawn(before) && drawn(resumed) <= drawn(before) + drawnBetween(before, resumed) + 2)
  await world.elapse(next, 60)
  await back.see(({ self }) => !self.ship.fuel.some(Boolean))
  exact(resumed, back.last())
  // Continuous work writes nothing. The next request commits it.
  assert.deepEqual((await shipOf(world, shipId)).revision, 4)
  assert.equal((await back.ask(machine(back, 'load-fuel', { slot: 4, itemId: 'biomass' }))).status, 'accepted')
  const { state } = await shipOf(world, shipId)
  assert.ok(Math.abs(state.funding.power.freeQ / 60 + reserveJ - back.last().self.ship.chargeJ) < itemJ.biomass / 2)
  assert.deepEqual(state.funding.fuel.converted, { mineral: 2 })
  // Two mineral hold 1 GJ, and the Core lasts 600 GJ. The biomass has barely started.
  const [points, share] = state.modules.core.durability.split('/').map(Number)
  assert.ok(points / share <= 1000 - 1000 / 600 && points / share > 1000 - 1500 / 600, state.modules.core.durability)
  assert.deepEqual((await run(world, runId)).carried.inventory.items, { mineral: 1 })

  // Out of reach the panel stays visible, but fuel does not move.
  await back.ask({ kind: 'move', x: -1, y: 0 })
  await back.see(({ entities }) => Number(entities.find(({ id }) => id === runId).position.offsets[0]) < -.2)
  await back.ask({ kind: 'move', x: 0, y: 0 })
  assert.equal((await back.ask(machine(back, 'load-fuel', { slot: 1, itemId: 'mineral' }))).status, 'rejected')
})

test('permitted characters repair the Core and the thrusters in their own places, with carried minerals', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const accounts = [await world.account('Mechanic'), await world.account('Pilot')]
  const owner = await newCharacter(core, accounts[0]), pilot = await newCharacter(core, accounts[1])
  const { shipId } = owner
  const { actorId } = await run(world, pilot.runId)
  await world.collection('ship_custody').updateOne({ shipId }, { $push: { craftingGrants: { actorId, containerIds: ['cargo:' + shipId] } } })
  await prepare(world, owner, atMachine(shipId, 'core'), { mineral: 5 })
  await prepare(world, pilot, { ...atMachine(shipId, 'core'), position: [.9, 0, -3.6] }, { mineral: 2 })
  assert.equal(await core.close(), undefined)
  // 250 points used up on each, in the record and in the live progress.
  const wear = modules => Object.fromEntries(Object.entries(modules).map(([id, module]) => [id, id === 'storage' ? module : { ...module, durability: '750/1' }]))
  const { state: { modules } } = await shipOf(world, shipId)
  await world.collection('ship_custody').updateOne({ shipId }, { $set: { 'state.modules': wear(modules) } })
  await rewriteCheckpoint(world, { edit: chunks => chunks.map(chunk => {
    if (chunk.kind !== 'scheduler') return chunk
    const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    for (const { machines } of entries) machines.modules = wear(machines.modules)
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
  }) })
  core = await world.start()
  const [client, partner] = await Promise.all(accounts.map(async account => core.connect(await account.login())))
  for (const person of [client, partner]) await person.ask({ kind: 'enter' })
  for (const person of [client, partner]) await person.see(({ self }) => self?.ship)
  const repair = (module, minerals, person = client) => machine(person, 'repair-module', { module, minerals })
  const conditions = () => ['core', 'thruster'].map(id => client.last().self.ship.modules[id].condition)
  assert.deepEqual(conditions(), [750, 750])
  // The thrusters are serviced at the cockpit, out of reach from here.
  for (const request of [repair('core', 4), repair('thruster', 1), { ...repair('core', 1), shipRevision: '9' }]) {
    assert.equal((await client.ask(request)).status, 'rejected', JSON.stringify(request))
  }
  const request = repair('core', 3)
  const { result } = await client.ask(request, 'mend')
  assert.deepEqual(result, { kind: 'repair-module', shipId, carriedRevision: '1', shipRevision: '1' })
  assert.deepEqual((await client.ask(request, 'mend')).result, result)
  await client.see(({ self }) => self.ship.revision === '1')
  assert.deepEqual([conditions(), client.last().self.cargo.items], [[1000, 750], { mineral: 2 }])

  // Two requests that saw the same thrusters cannot both settle.
  await partner.see(({ self }) => self.ship.revision === '1')
  assert.equal((await partner.ask(repair('core', 1, partner))).status, 'rejected')
  const answers = await Promise.all([1, 2].map(() => partner.ask(repair('thruster', 1, partner))))
  assert.deepEqual(answers.map(({ status }) => status).sort(), ['accepted', 'rejected'])
  await client.see(({ self }) => self.ship.revision === '2')
  assert.deepEqual(conditions(), [1000, 850])
  assert.deepEqual((await run(world, pilot.runId)).carried.inventory.items, { mineral: 1 })
  assert.equal((await shipOf(world, shipId)).state.modules.thruster.durability, '850/1')
  assert.equal(core.simulation.ready(), true)
})

test('a storage upgrade closes the storage, continues through a restart and then holds more', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Outfitter')
  const owner = await newCharacter(core, account)
  const { shipId } = owner
  await world.collection('ship_custody').updateOne({ shipId }, { $set: { [`state.stores.cargo:${shipId}.items`]: { mineral: 1 } } })
  // Between the Core and the storage, within reach of both.
  await prepare(world, owner, inBay(shipId, 3), { mineral: 8, biomass: 4 })
  let { client } = owner
  const upgrade = (module, property, level) => machine(client, 'upgrade-module', { module, property, level })
  const modules = () => client.last().self.ship.modules
  const settled = async request => {
    const answer = await client.ask(request)
    assert.equal(answer.status, 'accepted', JSON.stringify(request))
    await client.see(({ self }) => self.ship.revision === answer.result.shipRevision)
  }
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.ship && self.storage)
  for (const request of [upgrade('storage', 'capacity', 2), upgrade('thruster', 'durability', 1), upgrade('storage', 'durability', 1)]) {
    assert.equal((await client.ask(request)).status, 'rejected', JSON.stringify(request))
  }
  await settled(upgrade('core', 'capacity', 1))
  assert.deepEqual([client.last().self.ship.capacityJ, modules().core.levels], [90_000_000_000, { capacity: 1 }])

  const before = client.last()
  await settled(upgrade('storage', 'capacity', 1))
  assert.deepEqual([client.last().self.cargo.items, before.self.ship.stock, client.last().self.ship.stock], [{}, { mineral: 1 }, {}])
  const refused = async () => assert.equal((await client.ask(move(client, 'take'))).status, 'rejected')
  await refused()
  await world.elapse(core, 30)
  await client.see(() => modules().storage.upgrading.progress > .4)
  const { progress } = modules().storage.upgrading
  assert.equal(await core.close(), undefined)
  core = await world.start()
  client = await core.connect(await account.login())
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.ship && self.storage)
  assert.ok(modules().storage.upgrading.progress >= progress)
  await refused()
  await world.elapse(core, 40)
  await client.see(() => modules().storage.levels.capacity === 1)
  const { capacityGrams, capacitySlots, items } = client.last().self.storage[0]
  assert.deepEqual([capacityGrams, capacitySlots, items], [75_000, 18, { mineral: 1 }])
  assert.deepEqual(client.last().self.ship.stock, { mineral: 1 })
  // The work took exactly 5 kW for one minute. Ship systems took the rest, and downtime took nothing.
  assert.ok(systemsJ(client.last(), -300_000) - systemsJ(before) <= drawnBetween(before, client.last()) + 2)
  assert.ok(systemsJ(client.last(), -300_000) - systemsJ(before) >= 60 * 5000)
  assert.equal((await client.ask(move(client, 'take'))).status, 'accepted')
  assert.equal(core.simulation.ready(), true)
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
  await client.see(({ self }) => self?.ship?.chargeJ === reserveJ)
  assert.equal((await act(client, 'sit', shipId + ':cockpit')).status, 'rejected')
})

test('two people craft from shared stock on shared power and claim each result once', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const accounts = [await world.account('Maker'), await world.account('Helper')]
  const maker = await newCharacter(core, accounts[0]), helper = await newCharacter(core, accounts[1])
  const { shipId } = maker
  const containerId = 'cargo:' + shipId
  const { actorId } = await run(world, helper.runId)
  await world.collection('ship_custody').updateOne({ shipId }, { $push: { craftingGrants: { actorId, containerIds: [containerId] } },
    $set: { [`state.stores.${containerId}.items`]: { mineral: 1, biomass: 1 } } })
  await prepare(world, maker, atMachine(shipId, 'bench'), { mineral: 3 })
  await prepare(world, helper, atMachine(shipId, 'fabricator'))
  for (const { client } of [maker, helper]) await client.ask({ kind: 'enter' })
  const at = revision => Promise.all([maker, helper].map(({ client }) => client.see(({ self }) => self?.ship?.revision === revision)))
  const start = (client, name, recipeId) => machine(client, 'start-job', { machine: name, recipeId })
  const claim = (client, name, jobId) => machine(client, 'claim-output', { machine: name, jobId })
  const refused = async requests => {
    for (const [client, request] of requests) assert.equal((await client.ask(request)).status, 'rejected', JSON.stringify(request))
  }
  await at('0')
  const unworked = helper.client.last()
  const [make, help] = [maker.client, helper.client]
  const temperature = 'module:temperature:t1', marker = 'field-marker-kit:v1'
  await refused([[make, start(make, 'fabricator', marker)], [help, start(help, 'bench', temperature)], [make, start(make, 'bench', 'repair')],
    [make, start(make, 'bench', 'module:poison:t3')], [help, start(help, 'fabricator', temperature)], [make, claim(make, 'bench', 0)]])

  // The maker's own mineral goes first, and the biomass comes from the hold.
  const first = start(make, 'bench', temperature)
  const started = await make.ask(first, 'start')
  assert.equal(started.status, 'accepted')
  assert.deepEqual((await make.ask(first, 'start')).result, started.result)
  await at('1')
  assert.deepEqual([make.last().self.cargo.items, make.last().self.ship.stock], [{ mineral: 2 }, { mineral: 1 }])
  await refused([[make, start(make, 'bench', 'module:radiation:t1')]])
  assert.equal((await help.ask(start(help, 'fabricator', marker))).status, 'accepted')
  await at('2')
  assert.deepEqual(help.last().self.ship.stock, {})
  assert.deepEqual([help.last().self.ship.fabricator.job.recipeId, help.last().self.ship.bench.job.id], [marker, 1])
  await refused([[make, claim(make, 'bench', 1)]])
  await world.elapse(core, 21)
  await help.see(({ self: { ship } }) => ship.fabricator.output && ship.bench.output)
  assert.ok(Math.abs(systemsJ(help.last(), -100_000 - 30_000) - systemsJ(unworked) - drawnBetween(unworked, help.last())) <= 2)

  // Finished work waits in its machine through a restart.
  assert.equal(await core.close(), undefined)
  // Leave energy for less than a third of the next job and the scanner beside it, with ship systems off.
  await rewriteCheckpoint(world, { edit: chunks => chunks.map(chunk => {
    if (chunk.kind !== 'scheduler') return chunk
    const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    for (const { machines } of entries) Object.assign(machines, { systemsWatts: 0, power: { ...machines.power, freeQ: 2000 * 300 } })
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
  }) })
  core = await world.start()
  const people = await Promise.all(accounts.map(async account => core.connect(await account.login())))
  for (const client of people) await client.ask({ kind: 'enter' })
  for (const client of people) await client.see(({ self }) => self?.ship)
  const [back, partner] = people
  assert.deepEqual(back.last().self.ship.bench, { output: { jobId: 1, recipeId: temperature } })
  await refused([[back, start(back, 'bench', 'module:radiation:t1')], [back, claim(back, 'bench', 2)], [partner, claim(partner, 'bench', 1)]])
  const answers = await Promise.all([1, 2].map(() => back.ask(claim(back, 'bench', 1))))
  assert.deepEqual(answers.map(({ status }) => status).sort(), ['accepted', 'rejected'])
  await partner.see(({ self }) => self.ship.revision === '3')
  await refused([[back, claim(back, 'bench', 1)]])
  assert.equal((await partner.ask(claim(partner, 'fabricator', 1))).status, 'accepted')
  await back.see(({ self }) => self.ship.revision === '4')
  assert.deepEqual((await run(world, helper.runId)).carried.inventory.items, { [marker]: 1 })
  const { inventory } = (await run(world, maker.runId)).carried
  assert.deepEqual(inventory.equipment.instances.filter(({ id }) => id.includes('bench')),
    [{ id: `gear:0:bench-${shipId}-1`, definitionId: temperature, remaining: '1000/1', location: { kind: 'inventory' } }])

  // A job pauses without energy, keeps its work, and resumes when the Core has fuel.
  assert.equal((await back.ask(start(back, 'bench', 'module:radiation:t1'))).status, 'accepted')
  await world.elapse(core, 8)
  await back.see(({ self }) => self.ship.bench.job?.paused)
  const { progress } = back.last().self.ship.bench.job
  assert.ok(progress > .2 && progress < 1 / 3)
  await world.elapse(core, 20)
  const paused = back.last()
  // Too little is left for one more tick of the scanner.
  assert.ok(paused.self.ship.chargeJ - reserveJ <= 5)
  assert.equal(paused.self.ship.bench.job.progress, progress)
  assert.equal((await back.ask(machine(back, 'load-fuel', { slot: 0, itemId: 'mineral' }))).status, 'accepted')
  await world.elapse(core, 11)
  await back.see(({ self }) => self.ship.bench.output?.jobId === 2)
  const { ship } = back.last().self
  const scannerJ = paused.self.ship.chargeJ + 30_000 * (progress - 1) + itemJ.mineral * (1 - ship.fuel[0].remaining) - ship.chargeJ
  assert.ok(scannerJ > 0 && scannerJ <= drawnBetween(paused, back.last()) * 300 / 5300 + 5000, String(scannerJ))
  assert.equal(core.simulation.ready(), true)
})

test('a player builds the utility locker, stores in it, and everyone sees it', options, async t => {
  const world = await online(t)
  const core = await world.start()
  const owner = await newCharacter(core, await world.account('Joiner'))
  const guest = await newCharacter(core, await world.account('Visitor'))
  const { client, shipId } = owner, box = 'locker:' + shipId
  const mount = atMachine(shipId, 'locker')
  await prepare(world, owner, mount, { mineral: 4, biomass: 1 })
  // The guest stands where the locker will be.
  await prepare(world, guest, { ...mount, position: [-1.9, 0, -2.0] }, { mineral: 2 })
  for (const person of [owner, guest]) await person.client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.ship)
  const plan = () => machine(client, 'plan-locker'), supply = (itemId, count) => machine(client, 'supply-locker', { itemId, count })
  const shown = who => who.last().entities.find(({ id }) => id === shipId).locker
  const settled = async (request, operationId) => {
    const answer = await client.ask(request, operationId)
    assert.equal(answer.status, 'accepted', JSON.stringify(request))
    await client.see(({ self: { ship } }) => ship.revision === answer.result.shipRevision)
    return answer
  }
  assert.equal(shown(client), undefined)
  assert.equal((await client.ask(supply('mineral', 1))).status, 'rejected')
  assert.equal((await guest.client.ask({ ...plan(), carriedRevision: '0' })).status, 'rejected')
  const planned = plan(), first = await settled(planned, 'plan')
  assert.deepEqual((await client.ask(planned, 'plan')).result, first.result)
  assert.equal((await client.ask({ ...planned, carriedRevision: '1' })).status, 'rejected')
  await guest.client.see(() => shown(guest.client) === 'planned')
  await settled(supply('mineral', 2))
  assert.deepEqual([client.last().self.cargo.items, client.last().self.ship.locker], [{ mineral: 2, biomass: 1 }, { items: { mineral: 2 }, progress: 0 }])
  for (const request of [supply('mineral', 1), supply('biomass', 2), plan()]) assert.equal((await client.ask(request)).status, 'rejected')
  await settled(machine(client, 'cancel-locker'))
  assert.deepEqual([client.last().self.cargo.items, client.last().self.ship.locker], [{ mineral: 4, biomass: 1 }, undefined])
  await settled(plan())
  await settled(supply('mineral', 2))
  await settled(supply('biomass', 1))
  assert.equal((await client.ask(machine(client, 'cancel-locker'))).status, 'rejected')

  // The end waits until the guest steps away. Until then nothing can be stored.
  await world.elapse(core, 10)
  await client.see(({ self }) => self.ship.locker.progress > .99)
  assert.deepEqual([shown(client), client.last().self.storage], ['planned', undefined])
  const store = values => ({ kind: 'move-items', containerId: box, direction: 'store', itemId: 'mineral', count: 1,
    carriedRevision: client.last().self.cargo.revision, storedRevision: client.last().self.ship.revision, ...values })
  assert.equal((await client.ask(store())).status, 'rejected')
  assert.equal((await guest.client.ask({ kind: 'walk-to', frameId: 'ship:' + shipId, x: .9, y: 1.2 })).status, 'accepted')
  await guest.client.see(() => shown(guest.client) === 'built')
  await client.see(({ self }) => self.storage)
  assert.deepEqual(client.last().self.storage.map(({ id, capacityGrams, capacitySlots, grams }) => [id, capacityGrams, capacitySlots, grams]), [[box, 5000, 2, 0]])
  assert.equal((await client.ask(store())).status, 'accepted')
  await client.see(({ self }) => self.storage[0].items.mineral === 1)
  assert.deepEqual([client.last().self.ship.stock, client.last().self.cargo.items], [{ mineral: 1 }, { mineral: 1 }])
  assert.equal((await client.ask(store({ containerId: 'cargo:' + shipId }))).status, 'rejected')
  assert.equal((await guest.client.ask({ ...store(), carriedRevision: '0' })).status, 'rejected')
  assert.equal(guest.client.last().self.storage, undefined)

  // It all stands after an orderly restart.
  assert.equal(await core.close(), undefined)
  const back = await (await world.start()).connect(await owner.account.login())
  await back.ask({ kind: 'enter' })
  await back.see(({ self }) => self?.storage)
  assert.deepEqual([back.last().self.storage[0].items, shown(back)], [{ mineral: 1 }, 'built'])
})
