const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { act, atMachine, drawnBetween, inBay, itemJ, machine, move, newCharacter, prepare, run, systemsJ } = require('./cargo-fixture.cjs')
const { briefLease, connect, database, entryPoint, notInOrbit, rewriteCheckpoint, settings, until } = require('./fixture.cjs')

const recipeId = 'module:radiation:t1'
const jobJ = 30_000

/** One character in a compiled Core that can be killed at any moment. */
async function killable(t, place, items) {
  const env = await database(t)
  const { port, start } = await entryPoint(env, { simulation: { ...settings.simulation, ...briefLease } })
  let process = await start()
  const core = { connect: token => connect(`ws://127.0.0.1:${port}${gameplayPath}`, token) }
  const person = await newCharacter(core, await env.account('Machinist'))
  const { shipId, runId } = person
  await prepare(env, person, place(shipId), items)
  let revision = 0

  async function restart(meanwhile = async () => {}, wake = true) {
    assert.ok(process.child.kill('SIGKILL'))
    assert.deepEqual(await process.exited, [null, 'SIGKILL'])
    await person.client.closed
    await env.endAbandonedTransactions()
    await until(async () => (await env.db.collection('simulation_metadata').findOne({ _id: 'universe' })).expiresAt < new Date())
    await meanwhile()
    process = await start()
    person.client = await until(async () => core.connect(await person.account.login()).catch(() => null))
    if (wake) await enter()
  }
  async function enter() {
    await person.client.ask({ kind: 'enter' })
    await person.client.see(({ self }) => self?.ship)
  }
  /** Kill Core around one request, then retry it. Exactly one outcome settles. */
  async function killDuring(intent, moment) {
    const operationId = randomUUID()
    void person.client.ask(intent, operationId).catch(() => {})
    if (moment === 'settling') await delay(15)
    if (moment === 'committed') await until(async () => (await run(env, runId)).carried.revision > revision)
    await restart()
    // The crash can take unfinished checkpoint progress back, so output that was shown may need a moment to finish again.
    if (intent.kind === 'claim-output') await person.client.see(({ self: { ship } }) => ship.bench.output || ship.revision !== String(revision))
    const answer = await person.client.ask(intent, operationId)
    assert.equal(answer.status, 'accepted')
    revision++
    assert.deepEqual([answer.result.carriedRevision, answer.result.shipRevision], [String(revision), String(revision)])
    assert.deepEqual((await person.client.ask(intent, operationId)).result, answer.result)
    await person.client.see(({ self }) => self.ship.revision === String(revision))
  }
  await enter()
  return { env, person, restart, killDuring }
}

test('killing Core while machines run never loses, repeats or reverts a job, its materials or its energy', { timeout: 120_000 }, async t => {
  const { env, person, restart, killDuring: kill } = await killable(t, shipId => atMachine(shipId, 'bench'), { mineral: 5 })
  const { shipId, runId } = person
  let revision = 0

  /** Energy and materials agree with each other in every snapshot, however far a crash took them back. */
  function balanced(snapshot) {
    const { self: { cargo, ship: { fuel, bench: { job, output } } } } = snapshot
    const slots = fuel.filter(Boolean)
    const worked = job ? job.progress * jobJ : output || revision > 2 ? jobJ : 0
    const converted = revision ? 1 - (slots[0]?.remaining ?? 0) : 0
    // Downtime draws nothing, so the ship systems can only have used less than this.
    const drawn = systemsJ(snapshot, converted * itemJ.mineral - worked)
    assert.ok(drawn >= 0 && drawn <= drawnBetween({ tick: '0' }, snapshot) + 2, JSON.stringify(snapshot.self.ship))
    assert.equal(cargo.items.mineral, 5 - (revision > 0) - (revision > 1) - (revision > 3))
  }
  async function killDuring(intent, moment) {
    await kill(intent, moment)
    revision++
    balanced(person.client.last())
  }

  balanced(person.client.last())
  await killDuring(machine(person.client, 'load-fuel', { slot: 0, itemId: 'mineral' }), 'sent')
  await killDuring(machine(person.client, 'start-job', { machine: 'bench', recipeId }), 'committed')

  // Paid work since the last commit is not lost beyond the checkpoint interval.
  await until(() => person.client.last().self.ship.bench.job.progress > .5)
    .catch(() => until(() => person.client.last().self.ship.bench.job.progress > .5))
  const shown = person.client.last().self.ship.bench.job.progress
  await restart()
  const { job, output } = person.client.last().self.ship.bench
  assert.ok(output || job.progress > shown - 6 / 15, `${job?.progress} after ${shown}`)
  balanced(person.client.last())

  const finished = () => person.client.last().self.ship.bench.output
  await until(finished).catch(() => until(finished)).catch(() => until(finished))
  balanced(person.client.last())
  await killDuring(machine(person.client, 'claim-output', { machine: 'bench', jobId: 1 }), 'settling')
  assert.equal((await person.client.ask(machine(person.client, 'claim-output', { machine: 'bench', jobId: 1 }))).status, 'rejected')

  // Converting the mineral has worn the Core by less than a point, and one repair takes one whole mineral.
  assert.equal(person.client.last().self.ship.modules.core.condition, 999)
  await killDuring(machine(person.client, 'repair-module', { module: 'core', minerals: 1 }), 'committed')
  const { equipment } = (await run(env, runId)).carried.inventory
  assert.deepEqual(equipment.instances.filter(({ definitionId }) => definitionId === recipeId).map(({ id }) => id), [`gear:0:bench-${shipId}-1`])
  const { state: { bench, funding } } = await env.db.collection('ship_custody').findOne({ shipId })
  assert.deepEqual([bench.started, bench.claimed, bench.job, bench.tray], [1, 1, null, null])
  assert.equal(funding.fuel.queue.filter(Boolean).length + (funding.fuel.converted.mineral ?? 0), 1)
})

test('killing Core around a module upgrade spends its materials once and keeps the paid work', { timeout: 120_000 }, async t => {
  const { env, person, restart, killDuring } = await killable(t, inBay, { mineral: 5, biomass: 2 })
  const { shipId } = person
  await killDuring(machine(person.client, 'upgrade-module', { module: 'storage', property: 'capacity', level: 1 }), 'committed')
  const shown = () => person.client.last().self
  assert.deepEqual(shown().cargo.items, { mineral: 1 })
  // Paid work since the last commit is not lost beyond the checkpoint interval.
  await until(() => shown().ship.modules.storage.upgrading.progress > .15).catch(() => until(() => shown().ship.modules.storage.upgrading.progress > .15))
  const { progress } = shown().ship.modules.storage.upgrading
  await restart()
  const { storage } = shown().ship.modules
  assert.ok(storage.upgrading.progress > progress - 6 / 60, `${storage.upgrading.progress} after ${progress}`)
  assert.equal((await person.client.ask(move(person.client, 'store'))).status, 'rejected')
  const { state: { stores } } = await env.db.collection('ship_custody').findOne({ shipId })
  assert.deepEqual([shown().storage[0].capacityGrams, stores['cargo:' + shipId].capacityGrams], [75_000, 75_000])
})

test('killing Core while a locker is built loses no material and keeps what was stored', { timeout: 120_000 }, async t => {
  const { env, person, restart, killDuring } = await killable(t, shipId => atMachine(shipId, 'locker'), { mineral: 3, biomass: 1 })
  const { shipId } = person, box = 'locker:' + shipId
  const shown = () => person.client.last().self
  await killDuring(machine(person.client, 'plan-locker'), 'committed')
  await killDuring(machine(person.client, 'supply-locker', { itemId: 'mineral', count: 2 }), 'sent')
  assert.deepEqual([shown().cargo.items, shown().ship.locker], [{ mineral: 1, biomass: 1 }, { items: { mineral: 2 }, progress: 0 }])
  await killDuring(machine(person.client, 'supply-locker', { itemId: 'biomass', count: 1 }), 'committed')
  await until(() => shown().storage).catch(() => until(() => shown().storage))
  const { cargo, ship } = shown()
  assert.equal((await person.client.ask({ kind: 'move-items', containerId: box, direction: 'store', itemId: 'mineral', count: 1,
    carriedRevision: cargo.revision, storedRevision: ship.revision })).status, 'accepted')
  // The crash can take unfinished assembly back, but never the stored item.
  await restart()
  await until(() => shown().storage).catch(() => until(() => shown().storage))
  assert.deepEqual([shown().cargo.items, shown().storage[0].items, shown().ship.locker.items], [{}, { mineral: 1 }, { mineral: 2, biomass: 1 }])
  const { state } = await env.db.collection('ship_custody').findOne({ shipId })
  assert.deepEqual([state.stores[box].items, state.locker.items], [{ mineral: 1 }, { mineral: 2, biomass: 1 }])
})

test('killing Core around pod work, sleep and death settles each once and never wakes the dead', { timeout: 120_000 }, async t => {
  const beside = shipId => ({ kind: 'ship-local', supportId: shipId, position: [-1.2, 0, .5] })
  const { env, person, restart, killDuring } = await killable(t, beside, { mineral: 5, biomass: 2 })
  const { shipId, podId, runId } = person
  const pods = env.db.collection('stasis_pods')
  await killDuring(machine(person.client, 'upgrade-module', { module: 'pod', property: 'durability', level: 1 }), 'committed')
  assert.deepEqual((await pods.findOne({ _id: podId })).upgrade.commissioning, { property: 'durability', remainingQ: 18_000_000 })
  assert.deepEqual(person.client.last().self.cargo.items, { mineral: 1 })

  assert.equal((await act(person.client, 'enter-pod', podId)).status, 'accepted')
  const { confirmationId } = (await person.client.ask({ kind: 'prepare-logout' })).result
  assert.equal((await person.client.ask({ kind: 'confirm-logout', confirmationId })).result.kind, 'safe-logout')
  await restart()
  assert.equal((await run(env, runId)).status, 'alive')
  const { pod } = person.client.last().self.ship.modules
  assert.ok(pod.condition >= 999 && pod.upgrading, JSON.stringify(pod))

  // Asleep again, with four seconds of pod life left in a checkpoint that already has the upgrade.
  const again = (await person.client.ask({ kind: 'prepare-logout' })).result
  assert.equal((await person.client.ask({ kind: 'confirm-logout', confirmationId: again.confirmationId })).result.kind, 'safe-logout')
  await delay(6000)
  await restart(() => rewriteCheckpoint({ db: env.db, collection: name => env.db.collection(name) }, { edit: chunks => chunks.map(chunk => {
    if (chunk.kind !== 'scheduler') return chunk
    const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    for (const { machines } of entries) machines.pod.power.durability = 4 * 60
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
  }) }), false)
  await until(async () => (await run(env, runId)).status === 'dead').catch(() => until(async () => (await run(env, runId)).status === 'dead'))
  await restart(undefined, false)
  const { result } = await person.client.ask({ kind: 'enter' })
  assert.deepEqual([result.kind, result.outcome.cause], ['terminal', 'wear'])
  assert.equal(await env.db.collection('character_terminal_outcomes').countDocuments(), 1)
  const loot = await env.db.collection('character_loot_outcomes').find(notInOrbit).toArray()
  assert.deepEqual(loot.map(({ frame, items }) => [frame.supportId, items]), [[shipId, { mineral: 1 }]])
  assert.equal((await pods.findOne({ _id: podId })).status, 'disabled')
})
