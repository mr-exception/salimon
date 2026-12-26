const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, inBay, move, machine, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { online, rewriteCheckpoint } = require('./fixture.cjs')

const entity = (client, id) => client.last().entities.find(entry => entry.id === id)
const divisor = (a, b) => b ? divisor(b, a % b) : a
const reduced = (a, b) => `${a / divisor(a, b)}/${b / divisor(a, b)}`
const flightOf = (client, shipId) => entity(client, shipId)?.flight

test('only the seated owner flies a closed Scout to orbit and back, through restarts, for exactly the energy it used', { timeout: 120_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const accounts = [await world.account('Pilot'), await world.account('Passenger')]
  const owner = await newCharacter(core, accounts[0]), guest = await newCharacter(core, accounts[1])
  const { shipId } = owner
  const aboard = position => ({ kind: 'ship-local', supportId: shipId, position })
  await prepare(world, owner, aboard([.9, 0, -3.6]), { mineral: 1 })
  await prepare(world, guest, aboard([0, 0, 4.6]))
  for (const { client } of [owner, guest]) await client.ask({ kind: 'enter' })
  const { client } = owner
  await client.see(({ self }) => self?.ship)
  const revision = () => client.last().self.ship.revision
  const start = program => ({ kind: 'start-flight', program, shipRevision: revision() })
  const refused = async (who, intent) => assert.equal((await who.ask(intent)).status, 'rejected', JSON.stringify(intent))

  await refused(client, start('takeoff'))
  assert.equal((await act(client, 'sit', shipId + ':cockpit')).status, 'accepted')
  await refused(client, start('takeoff'))
  assert.equal((await act(guest.client, 'close', shipId + ':entry')).status, 'accepted')
  await client.see(() => entity(client, shipId).door === 'closed')
  await refused(guest.client, start('takeoff'))
  await refused(client, { kind: 'forecast-flight', program: 'landing' })
  await refused(client, { ...start('takeoff'), shipRevision: '7' })

  const { result: quote } = await client.ask({ kind: 'forecast-flight', program: 'takeoff' })
  assert.equal(quote.kind, 'flight-forecast')
  // 5 points for every GJ.
  assert.ok(Math.abs(quote.thrusterWear - quote.energyJ * 5 / 1e9) < 1e-6)
  assert.ok(Math.abs(quote.reserveJ / quote.energyJ - 1.25) < 1e-6 && quote.reserveJ < quote.freeJ)
  assert.equal(revision(), '0')
  const before = client.last()
  const request = start('takeoff')
  const started = await client.ask(request, 'go')
  assert.equal(started.result.kind, 'flight-started')
  assert.deepEqual((await client.ask(request, 'go')).result, started.result)
  await client.see(() => flightOf(client, shipId)?.status === 'takeoff')
  await refused(client, start('takeoff'))
  assert.equal((await act(guest.client, 'open', shipId + ':entry')).status, 'rejected')
  await world.elapse(core, 60)
  await guest.client.see(() => flightOf(guest.client, shipId)?.velocity[1] > 5)

  // The program continues through a restart, also for the time that Core was down.
  assert.equal(await core.close(), undefined)
  world.skip(quote.seconds)
  core = await world.start()
  const pilot = await core.connect(await accounts[0].login())
  await pilot.ask({ kind: 'enter' })
  await pilot.see(({ self }) => self?.ship)
  assert.equal(flightOf(pilot, shipId).status, 'orbit')
  const radius = Math.hypot(...entity(pilot, shipId).position.offsets.map(Number))
  assert.ok(Math.abs(radius - 2_741_085 - 100_000) < 1000)
  const usedJ = before.self.ship.chargeJ - pilot.last().self.ship.chargeJ
  assert.equal(pilot.last().self.ship.modules.thruster.condition, Math.floor(1000 - quote.thrusterWear))
  assert.ok(usedJ > quote.energyJ * .99 && usedJ < quote.energyJ * 1.01 + 5e6)

  assert.equal((await act(pilot, 'sit', shipId + ':cockpit')).status, 'accepted')
  await refused(pilot, { ...start('takeoff'), shipRevision: pilot.last().self.ship.revision })
  const land = () => pilot.ask({ kind: 'start-flight', program: 'landing', shipRevision: pilot.last().self.ship.revision })
  const cancel = () => ({ kind: 'cancel-flight', shipRevision: pilot.last().self.ship.revision })
  await refused(pilot, cancel())
  const planned = await land(), charge = pilot.last().self.ship.chargeJ
  await pilot.see(() => flightOf(pilot, shipId).status === 'landing')
  await refused(pilot, { ...cancel(), shipRevision: '0' })
  // Any flight program keeps the thrusters busy, but coasting leaves them free for a repair.
  const chair = shipId + ':cockpit', repair = () => machine(pilot, 'repair-module', { module: 'thruster', minerals: 1 })
  assert.equal((await act(pilot, 'stand', chair)).status, 'accepted')
  await refused(pilot, repair())
  assert.equal((await act(pilot, 'sit', chair)).status, 'accepted')
  // While the landing still waits for its place in the orbit, it can be called off.
  assert.equal((await pilot.ask(cancel())).result.kind, 'flight-cancelled')
  await pilot.see(() => flightOf(pilot, shipId).status === 'orbit')
  assert.ok(Math.abs(pilot.last().self.ship.chargeJ - charge) < planned.result.energyJ / 100)
  assert.equal((await act(pilot, 'stand', chair)).status, 'accepted')
  const { result: repaired } = await pilot.ask(repair())
  assert.equal(repaired.kind, 'repair-module')
  await pilot.see(({ self: { ship } }) => ship.revision === repaired.shipRevision &&
    ship.modules.thruster.condition === Math.min(1000, Math.floor(1100 - quote.thrusterWear)))
  assert.equal((await act(pilot, 'sit', chair)).status, 'accepted')
  const landing = await land()
  assert.equal(landing.result.kind, 'flight-started')
  assert.ok(landing.result.touchdownMps < 5)
  await pilot.see(() => flightOf(pilot, shipId).status === 'landing')
  assert.equal(await core.close(), undefined)
  world.skip(Math.floor(landing.result.seconds) - 20)
  core = await world.start()
  const back = await core.connect(await accounts[0].login())
  await back.ask({ kind: 'enter' })
  await back.see(({ self }) => self?.ship)
  assert.equal(flightOf(back, shipId).status, 'landing')
  await world.elapse(core, 40)
  await back.see(() => entity(back, shipId) && !flightOf(back, shipId))
  const { state } = await world.collection('ship_custody').findOne({ shipId })
  assert.deepEqual(entity(back, shipId).position.offsets.map(Number), state.starter.landed.position)
  assert.equal((await act(back, 'close', shipId + ':entry')).status, 'rejected')
  assert.equal((await run(world, owner.runId)).status, 'alive')
  assert.equal(core.simulation.ready(), true)
})

test('a Scout without the energy or the thruster life for a flight and its margin stays on its site', { timeout: 60_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Broke')
  const owner = await newCharacter(core, account)
  const { shipId } = owner
  const chair = shipId + ':cockpit'
  await prepare(world, owner, { kind: 'ship-local', supportId: shipId, position: [.9, 0, -3.6] })
  assert.equal(await core.close(), undefined)
  // Close the door and leave one joule less than takeoff sets aside, of which the scanner takes a little.
  let freeQ = 40e9 * 60, thruster = { durability: '1000/1' }
  const edit = chunks => chunks.map(chunk => {
    const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    if (chunk.kind === 'ships') entries[0].door = 'closed'
    if (chunk.kind === 'scheduler') Object.assign(entries[0].machines.modules.thruster, thruster)
    if (chunk.kind === 'scheduler') Object.assign(entries[0].machines, { systemsWatts: 0, power: { ...entries[0].machines.power, freeQ } })
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
  })
  async function board() {
    await rewriteCheckpoint(world, { edit })
    core = await world.start()
    const client = await core.connect(await account.login())
    await client.ask({ kind: 'enter' })
    await client.see(({ self }) => self?.ship)
    assert.equal((await act(client, 'sit', chair)).status, 'accepted')
    const { result } = await client.ask({ kind: 'forecast-flight', program: 'takeoff' })
    return { result, start: () => client.ask({ kind: 'start-flight', program: 'takeoff', shipRevision: '0' }) }
  }
  const { result: { reserveJ } } = await board()
  assert.equal(await core.close(), undefined)
  freeQ = (reserveJ - 1) * 60
  const { result, start } = await board()
  assert.ok(result.freeJ < reserveJ && result.freeJ > reserveJ - 20_000)
  assert.equal((await start()).status, 'rejected')
  assert.equal(await core.close(), undefined)
  // Enough energy again, but the thrusters would last for the forecast and not for its margin.
  freeQ = 40e9 * 60
  thruster = { durability: reduced(BigInt(Math.floor(result.reserveJ * 60) - 100), 12_000_000_000n) }
  assert.equal((await (await board()).start()).status, 'rejected')
  assert.equal(await core.close(), undefined)
  // New thrusters are out of use while an upgrade is under way.
  thruster = { durability: '1000/1', commissioning: { property: 'durability', remainingQ: 18_000_000 } }
  assert.equal((await (await board()).start()).status, 'rejected')
  assert.equal(core.simulation.ready(), true)
  assert.equal((await world.collection('ship_custody').findOne({ shipId })).revision, 0)
})

/** Leave the ship falling from 20 km over ground that nobody has qualified, far from its site. */
const drop = shipId => chunks => chunks.map(chunk => {
  if (chunk.kind !== 'ships') return chunk
  const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
  const { flight } = entries.find(ship => ship.shipId === shipId)
  delete flight.program
  Object.assign(flight.motion, { positionM: [2_761_085, 0, 0], velocityMps: [0, 0, 0] })
  return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
})

test('a crash kills everyone aboard once and leaves a wreck that keeps the cargo', { timeout: 120_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const accounts = [await world.account('Pilot'), await world.account('Passenger'), await world.account('Bystander')]
  const [owner, guest, bystander] = [await newCharacter(core, accounts[0]), await newCharacter(core, accounts[1]), await newCharacter(core, accounts[2])]
  const { shipId } = owner
  const aboard = position => ({ kind: 'ship-local', supportId: shipId, position })
  await prepare(world, owner, inBay(shipId), { mineral: 3 })
  await prepare(world, guest, aboard([0, 0, 4.6]), { biomass: 2 })
  for (const { client } of [owner, guest, bystander]) await client.ask({ kind: 'enter' })
  await owner.client.see(({ self }) => self?.ship)
  assert.equal((await owner.client.ask(move(owner.client, 'store', 2))).status, 'accepted')
  assert.equal((await act(guest.client, 'close', shipId + ':entry')).status, 'accepted')
  assert.equal(await core.close(), undefined)
  // Take the pilot to the cockpit without the walk, and build a locker that holds one biomass.
  const locker = { items: { mineral: 2, biomass: 1 }, completedTicks: 300 }, box = 'locker:' + shipId
  await world.collection('ship_custody').updateOne({ shipId }, { $set: { 'state.locker': locker,
    ['state.stores.' + box]: { id: box, shipId, items: { biomass: 1 }, quantities: {}, capacityGrams: 5000, capacitySlots: 2 } } })
  await rewriteCheckpoint(world, { edit: chunks => chunks.map(chunk => {
    if (chunk.kind !== 'characters' && chunk.kind !== 'scheduler') return chunk
    const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    if (chunk.kind === 'characters') entries.find(({ runId }) => runId === owner.runId).frame.position = [.9, 0, -3.6]
    else entries.find(live => live.shipId === shipId).machines.locker = locker
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
  }) })
  core = await world.start()
  const pilot = await core.connect(await accounts[0].login())
  await pilot.ask({ kind: 'enter' })
  await pilot.see(({ self }) => self?.ship)
  assert.equal((await act(pilot, 'sit', shipId + ':cockpit')).status, 'accepted')
  const started = await pilot.ask({ kind: 'start-flight', program: 'takeoff', shipRevision: pilot.last().self.ship.revision })
  assert.equal(started.status, 'accepted')
  await world.elapse(core, 40)
  // High up, the program is the only safe way on.
  assert.equal((await pilot.ask({ kind: 'cancel-flight', shipRevision: pilot.last().self.ship.revision })).status, 'rejected')
  assert.equal(await core.close(), undefined)

  // The pilot returns before the impact. The passenger's connection is still lost from the restart.
  await rewriteCheckpoint(world, { edit: drop(shipId) })
  const names = (await world.db.listCollections().toArray()).map(({ name }) => name).filter(name => name.startsWith('simulation_checkpoint'))
  const beforeCrash = await Promise.all(names.map(async name => [name, await world.collection(name).find().toArray()]))
  core = await world.start()
  const falling = await core.connect(await accounts[0].login())
  await falling.ask({ kind: 'enter' })
  await falling.see(() => flightOf(falling, shipId)?.status === 'drifting')
  await world.elapse(core, 120)
  await falling.see(({ entities }) => entities.length === 0)
  const records = name => world.collection(name)
  for (const { runId } of [owner, guest]) {
    assert.equal((await run(world, runId)).status, 'dead')
    assert.equal((await records('character_terminal_outcomes').findOne({ _id: runId })).cause, 'crash')
  }
  assert.equal((await run(world, bystander.runId)).status, 'alive')
  assert.equal(await records('ship_custody').countDocuments({ shipId }), 0)
  assert.equal(await records('stasis_pods').countDocuments({ shipId, status: 'destroyed' }), 1)
  const [wreck, ...others] = await records('wreck_custody').find({ shipId }).toArray()
  assert.equal(others.length, 0)
  assert.equal(wreck.pose.kind, 'planet-fixed')
  assert.ok(wreck.pose.position[0] > 2_730_000 && Math.abs(wreck.pose.position[1]) < 1000)
  assert.deepEqual(wreck.parts.map(({ id, status }) => [id, status]), [['scout', 'destroyed-salvageable'], ['utility-locker', 'destroyed-salvageable']])
  const loot = await records('character_loot_outcomes').find({ 'frame.kind': 'wreck-local', 'frame.supportId': wreck._id }).toArray()
  const total = id => loot.reduce((sum, { items }) => sum + (items[id] ?? 0), 0)
  // Two stored and one carried mineral, the passenger's two biomass and the one in the locker.
  assert.deepEqual([total('mineral'), total('biomass')], [3, 3])
  const { materialGrams } = await records('ship_terminal_outcomes').findOne({ _id: shipId })
  assert.equal(materialGrams.opening, materialGrams.retained)

  // Recovery from a checkpoint of the falling ship applies the same outcome again, and the dead start over.
  assert.equal(await core.close(), undefined)
  for (const [name, documents] of beforeCrash) {
    await world.collection(name).deleteMany({})
    if (documents.length) await world.collection(name).insertMany(documents)
  }
  core = await world.start()
  const again = await core.connect(await accounts[0].login())
  const { result } = await again.ask({ kind: 'enter' })
  assert.deepEqual([result.kind, result.outcome.cause], ['terminal', 'crash'])
  assert.equal((await again.ask({ kind: 'provision' })).status, 'accepted')
  assert.equal(await records('wreck_custody').countDocuments({ 'pose.kind': 'planet-fixed' }), 1)

  // Someone who comes to the place sees the wreck where it lies, also after a restart.
  assert.equal(await core.close(), undefined)
  const [x, y, z] = wreck.pose.position
  await rewriteCheckpoint(world, { edit: chunks => chunks.map(chunk => {
    if (chunk.kind !== 'characters') return chunk
    const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    entries.find(({ runId }) => runId === bystander.runId).frame.position = [x, y + 20, z]
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
  }) })
  core = await world.start()
  const passer = await core.connect(await accounts[2].login())
  await passer.ask({ kind: 'enter' })
  await passer.see(({ entities }) => entities.some(entry => entry.wreck))
  const { position, ...found } = entity(passer, wreck._id)
  assert.deepEqual([found, position.offsets.map(Number)], [{ id: wreck._id, kind: 'object', revision: '0', wreck: true }, wreck.pose.position])
  assert.equal(core.simulation.ready(), true)
})

test('a crash while Core is down ends the character that slept aboard', { timeout: 60_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Sleeper')
  const owner = await newCharacter(core, account)
  const { shipId } = owner
  await prepare(world, owner, inBay(shipId), { mineral: 1 })
  await owner.client.ask({ kind: 'enter' })
  await owner.client.see(({ self }) => self?.ship)
  assert.equal(await core.close(), undefined)
  await rewriteCheckpoint(world, { edit: chunks => chunks.map(chunk => {
    const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    if (chunk.kind === 'ships') entries[0].door = 'closed'
    if (chunk.kind === 'characters') entries[0].frame.position = [.9, 0, -3.6]
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
  }) })
  core = await world.start()
  const client = await core.connect(await account.login())
  await client.ask({ kind: 'enter' })
  await client.see(({ self }) => self?.ship)
  assert.equal((await act(client, 'sit', shipId + ':cockpit')).status, 'accepted')
  assert.equal((await client.ask({ kind: 'start-flight', program: 'takeoff', shipRevision: client.last().self.ship.revision })).status, 'accepted')
  await world.elapse(core, 20)
  assert.equal(await core.close(), undefined)
  await rewriteCheckpoint(world, { edit: chunks => drop(shipId)(chunks).map(chunk => chunk.kind !== 'characters' ? chunk :
    { ...chunk, payload: Buffer.from(JSON.stringify({ version: 1, entries: [] })).toString('base64') }) })
  // It left the world safely before the fall.
  await world.collection('presence_records').updateOne({ _id: owner.runId }, { $set: { state: 'offline', sessionId: null } })
  world.skip(300)
  core = await world.start()
  await world.elapse(core, 5)
  const { cause } = await world.collection('character_terminal_outcomes').findOne({ _id: owner.runId })
  assert.equal(cause, 'destroyed')
  const { _id } = await world.collection('wreck_custody').findOne({ shipId })
  const loot = await world.collection('character_loot_outcomes').findOne({ runId: owner.runId })
  assert.deepEqual([loot.frame.kind, loot.frame.supportId, loot.items], ['wreck-local', _id, { mineral: 1 }])
  assert.equal(core.simulation.ready(), true)
})
