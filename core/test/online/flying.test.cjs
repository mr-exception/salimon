const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { online, rewriteCheckpoint } = require('./fixture.cjs')

const entity = (client, id) => client.last().entities.find(entry => entry.id === id)
const flightOf = (client, shipId) => entity(client, shipId)?.flight

test('only the seated owner flies a closed Scout to orbit and back, through restarts, for exactly the energy it used', { timeout: 120_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const accounts = [await world.account('Pilot'), await world.account('Passenger')]
  const owner = await newCharacter(core, accounts[0]), guest = await newCharacter(core, accounts[1])
  const { shipId } = owner
  const aboard = position => ({ kind: 'ship-local', supportId: shipId, position })
  await prepare(world, owner, aboard([.9, 0, -3.6]))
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
  assert.ok(usedJ > quote.energyJ * .99 && usedJ < quote.energyJ * 1.01 + 5e6)

  assert.equal((await act(pilot, 'sit', shipId + ':cockpit')).status, 'accepted')
  await refused(pilot, { ...start('takeoff'), shipRevision: pilot.last().self.ship.revision })
  const landing = await pilot.ask({ kind: 'start-flight', program: 'landing', shipRevision: pilot.last().self.ship.revision })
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

test('a Scout without the energy for a flight and its margin stays on its site', { timeout: 60_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Broke')
  const owner = await newCharacter(core, account)
  const { shipId } = owner
  const chair = shipId + ':cockpit'
  await prepare(world, owner, { kind: 'ship-local', supportId: shipId, position: [.9, 0, -3.6] })
  assert.equal(await core.close(), undefined)
  // Close the door and leave exactly one joule less than takeoff sets aside.
  let freeQ = 40e9 * 60
  const edit = chunks => chunks.map(chunk => {
    const { version, entries } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    if (chunk.kind === 'ships') entries[0].door = 'closed'
    if (chunk.kind === 'scheduler') Object.assign(entries[0].machines, { systemsWatts: 0, power: { ...entries[0].machines.power, freeQ } })
    return { ...chunk, payload: Buffer.from(JSON.stringify({ version, entries })).toString('base64') }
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
  assert.equal(result.freeJ, reserveJ - 1)
  assert.equal((await start()).status, 'rejected')
  assert.equal(core.simulation.ready(), true)
  assert.equal((await world.collection('ship_custody').findOne({ shipId })).revision, 0)
})
