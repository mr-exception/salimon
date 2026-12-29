const assert = require('node:assert/strict')
const { createHash, randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { operationWindowMs, operationWindows } = require('../../dist/online/operation-window')
const { act, beside, biomass, newCharacter, prepare } = require('./cargo-fixture.cjs')
const { editEntries, online, rewriteCheckpoint, until } = require('./fixture.cjs')

const mark = name => ({ kind: 'record-mark', name, note: '', landmarkId: null })
const hash = operationId => createHash('sha256').update(JSON.stringify(['client', operationId])).digest('hex')

async function player(world, core, name, frame) {
  const person = await newCharacter(core, await world.account(name))
  await prepare(world, person, frame ? frame(person) : await beside(biomass, 1.2))
  person.join = async core => {
    person.client = await core.connect(await person.account.login())
    await person.client.ask({ kind: 'enter' })
    await person.client.see(({ self }) => self)
    return person.client
  }
  await person.join(core)
  return person
}
const pilotSeat = ({ shipId }) => ({ kind: 'ship-local', supportId: shipId, position: [.9, 0, -3.6] })

test('an operation happens once, and its name never works again after its window and its records are gone', { timeout: 60_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const anna = await player(world, core, 'Anna'), bert = await player(world, core, 'Bert')
  // The world settles operations of its own meanwhile.
  const mine = { _id: { $regex: anna.account.id } }
  const [regionId, scope] = JSON.parse((await world.collection('simulation_critical_operations').findOne(mine))._id)
  assert.equal(scope, anna.account.id)
  const key = operationId => JSON.stringify([regionId, anna.account.id, hash(operationId)])
  const windowAt = (ageMs, account = anna.account) => operationWindows(world.transferKey, regionId, () => Date.now() - ageMs).issue(account.id) + ':' + randomUUID()
  const markers = world.collection('simulation_critical_operations'), receipts = world.collection('simulation_critical_receipts')
  const marks = async () => (await world.collection('field_journals').findOne({ 'marks.entries.0': { $exists: true } }))?.marks
  const status = async (intent, operationId, options) => (await anna.client.ask(intent, operationId, options)).status

  // It closes while the test runs.
  const closing = windowAt(operationWindowMs - 2500), first = await anna.client.ask(mark('First'), closing)
  assert.equal(first.status, 'accepted')
  assert.equal(await status(mark('Changed'), closing), 'rejected')
  const settled = await markers.countDocuments(mine)
  // Closed, foreign, forged and unnamed identities do nothing and leave nothing.
  assert.equal(await status(mark('Closed'), windowAt(operationWindowMs + 1000)), 'rejected')
  assert.equal(await status(mark('Foreign'), windowAt(0, bert.account)), 'rejected')
  assert.equal(await status(mark('Forged'), windowAt(0).replace(/:([^:])([^:]*):([^:]*)$/, (_, one, rest, name) => ':' + (one === 'A' ? 'B' : 'A') + rest + ':' + name)), 'rejected')
  assert.equal(await status(mark('Old page'), randomUUID(), { exact: true }), 'rejected')
  assert.equal(await markers.countDocuments(mine), settled)
  await delay(2600)

  // An outcome from before windows stays readable under its old name.
  const legacy = randomUUID(), { removeAt: _, ...marker } = await markers.findOne({ _id: key(closing) })
  await markers.insertOne({ ...marker, _id: key(legacy) })
  await receipts.insertOne({ ...await receipts.findOne({ _id: key(closing) }), _id: key(legacy) })
  for (const restart of [false, true]) {
    if (restart) {
      assert.equal(await core.close(), undefined)
      core = await world.start()
      await anna.join(core)
    }
    assert.deepEqual((await anna.client.ask(mark('First'), closing)).result, first.result)
    assert.deepEqual((await anna.client.ask(mark('First'), legacy, { exact: true })).result, first.result)
  }

  // MongoDB removes the records after the retry period.
  await markers.deleteOne({ _id: key(closing) })
  await receipts.deleteOne({ _id: key(closing) })
  assert.equal(await status(mark('First'), closing), 'rejected')
  assert.equal(await core.close(), undefined)
  core = await world.start()
  await anna.join(core)
  assert.equal(await status(mark('First'), closing), 'rejected')
  assert.deepEqual([(await marks()).revision, (await marks()).entries[0].name], [1, 'First'])
  assert.equal(await status(mark('Second')), 'accepted')
  assert.equal((await marks()).revision, 2)
  // The character's own receipts go as well. Its death and its ships have records of their own.
  assert.equal(await world.collection('character_operation_receipts').countDocuments({ removeAt: { $exists: false } }), 0)
})

test('an account cannot flood durable work over several connections, and can still walk and ask what happened', { timeout: 60_000 }, async t => {
  // One more operation every 20 seconds.
  const world = await online(t, { transport: { operationsPerMinute: 3, operationBurst: 4, forecastsPerMinute: 2 } })
  const core = await world.start(), markers = world.collection('simulation_critical_operations')
  // Creating the character and entering are operations, too.
  const anna = await player(world, core, 'Anna')
  const last = randomUUID(), done = await anna.client.ask(mark('One'), last)
  assert.equal(done.status, 'accepted')
  assert.equal((await anna.client.ask(mark('Two'))).status, 'accepted')
  const settled = await markers.countDocuments()
  for (const name of ['Three', 'Four']) assert.equal((await anna.client.ask(mark(name))).status, 'limited')
  assert.equal((await anna.client.ask({ kind: 'move', x: 0, y: 0 })).status, 'accepted')
  assert.deepEqual((await anna.client.ask(mark('One'), last)).result, done.result)
  assert.equal(await markers.countDocuments(), settled)
  // Entering again counts for the same account.
  const again = await core.connect(await anna.account.login())
  assert.equal((await again.ask({ kind: 'enter' })).status, 'limited')
  await player(world, core, 'Bert')
})

test('a forecast leaves no record, wears nothing and has its own limit', { timeout: 60_000 }, async t => {
  const world = await online(t, { transport: { forecastsPerMinute: 3 } })
  let core = await world.start()
  const pilot = await player(world, core, 'Pilot', pilotSeat)
  assert.equal(await core.close(), undefined)
  await rewriteCheckpoint(world, { edit: editEntries('ships', ships => { for (const ship of ships) ship.door = 'closed' }) })
  core = await world.start()
  const client = await pilot.join(core)
  const forecast = { kind: 'forecast-flight', program: 'takeoff' }
  // The world itself also records events now and then.
  const records = () => Promise.all(['simulation_critical_operations', 'simulation_critical_receipts', 'character_operation_receipts']
    .map(name => world.collection(name).countDocuments({ _id: { $regex: pilot.account.id } })))
  const canonical = () => Promise.all(['ship_custody', 'characters'].map(name => world.collection(name).find().sort({ _id: 1 }).toArray()))
  await client.see(({ self }) => self?.ship)
  assert.equal((await client.ask(forecast)).status, 'rejected')
  assert.equal((await act(client, 'sit', pilot.shipId + ':cockpit')).status, 'accepted')
  await client.see(({ self }) => self?.scanner)
  const before = [await records(), await canonical()]
  const { status, result } = await client.ask(forecast)
  assert.deepEqual([status, result.kind, result.energyJ > 0], ['accepted', 'flight-forecast', true])
  assert.equal((await client.ask({ kind: 'forecast-free', program: { kind: 'coast', ticks: 60 } })).result.kind, 'free-refused')
  assert.equal((await client.ask(forecast)).status, 'limited')
  assert.deepEqual([await records(), await canonical()], before)
  // Starting it is still a durable operation, decided against the ship of now.
  assert.equal((await client.ask({ kind: 'start-flight', program: 'takeoff', shipRevision: client.last().self.ship.revision })).status, 'accepted')
  assert.ok(before[0][0] > 0)
  assert.equal((await records())[0], before[0][0] + 1)
})

test('a running world removes the history that its checkpoints cover, and opens again without it', { timeout: 60_000 }, async t => {
  const world = await online(t)
  let core = await world.start()
  const anna = await player(world, core, 'Anna'), events = world.collection('simulation_critical_events')
  assert.equal((await anna.client.ask(mark('One'))).status, 'accepted')
  const early = (await events.find().toArray()).map(({ _id }) => _id)
  assert.ok(early.length >= 3)
  await world.elapse(core, 14 * 20)
  assert.equal((await anna.client.ask(mark('Late'))).status, 'accepted')
  // The cleanup follows a checkpoint and does not hold up the world.
  await until(async () => !await events.countDocuments({ _id: { $in: early } }))
  assert.ok(await events.countDocuments() > 0)
  assert.ok(await world.collection('simulation_checkpoint_chunks').countDocuments() <= 13 * 4)
  assert.equal(await core.close(), undefined)
  core = await world.start()
  const client = await anna.join(core)
  assert.ok(client.last().self.notebook)
})
