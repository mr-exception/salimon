const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, machine, newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { notInOrbit, online, rewriteCheckpoint, until } = require('./fixture.cjs')

const options = { timeout: 60_000 }
const aboard = (shipId, position) => ({ kind: 'ship-local', supportId: shipId, position })
const berth = [-2.2, 0, .5], beside = [-1.2, 0, .5]
const podOf = (world, podId) => world.collection('stasis_pods').findOne({ _id: podId })
const modules = client => client.last().self.ship.modules

/** Leave the stopped world with a pod that lasts for some more ticks, in its record and its live progress. */
async function age(world, podId, durability) {
  await world.collection('stasis_pods').updateOne({ _id: podId }, { $set: { 'power.durability': durability } })
  await rewriteCheckpoint(world, { edit: chunks => chunks.map(chunk => {
    if (chunk.kind !== 'scheduler') return chunk
    const { entries, ...rest } = JSON.parse(Buffer.from(chunk.payload, 'base64').toString())
    for (const { machines: { pod } } of entries) if (pod.power.podId === podId) pod.power.durability = durability
    return { ...chunk, payload: Buffer.from(JSON.stringify({ ...rest, entries })).toString('base64') }
  }) })
}
async function come(core, account) {
  const client = await core.connect(await account.login())
  const { result } = await client.ask({ kind: 'enter' })
  if (result.kind !== 'terminal') await client.see(({ self }) => self?.ship)
  return { client, result }
}
async function sleep(client) {
  const { result: { confirmationId, warning } } = await client.ask({ kind: 'prepare-logout' })
  assert.equal((await client.ask({ kind: 'confirm-logout', confirmationId })).result.kind, 'safe-logout')
  await client.see(({ self }) => !self)
  client.ws.close()
  await client.closed
  return warning
}

test('a sleeper wears its pod only while Core runs, dies once when the pod breaks, and a friend can repair the pod', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const accounts = [await world.account('Sleeper'), await world.account('Friend')]
  const sleeper = await newCharacter(core, accounts[0]), friend = await newCharacter(core, accounts[1])
  const { shipId, podId, runId } = sleeper
  const { actorId } = await run(world, friend.runId)
  await world.collection('ship_custody').updateOne({ shipId }, { $push: { craftingGrants: { actorId, containerIds: ['cargo:' + shipId] } } })
  await prepare(world, sleeper, aboard(shipId, berth), { mineral: 1 })
  await prepare(world, friend, aboard(shipId, beside), { mineral: 1 })
  assert.equal(await core.close(), undefined)
  await age(world, podId, 60 * 60)
  core = await world.start()
  const { client } = await come(core, accounts[0])
  const { client: helper } = await come(core, accounts[1])
  const repair = () => machine(helper, 'repair-module', { module: 'pod', minerals: 1 })
  // Nobody can work on a pod with someone inside.
  assert.equal((await helper.ask(repair())).status, 'rejected')
  const warning = await sleep(client)
  assert.equal(warning.cause, 'wear')
  assert.ok(warning.survivedTicks > 0 && warning.survivedTicks < 3600)
  await world.elapse(core, 20)
  assert.equal((await helper.ask(repair())).status, 'rejected')

  // Time without Core wears nothing.
  assert.equal(await core.close(), undefined)
  world.skip(300)
  core = await world.start()
  const { client: watching } = await come(core, accounts[1])
  assert.equal((await run(world, runId)).status, 'alive')
  assert.notEqual(modules(watching).pod.status, 'broken')
  await world.elapse(core, 45)
  await until(async () => (await run(world, runId)).status === 'dead')
  await watching.see(() => modules(watching).pod.status === 'broken')
  const outcomes = await world.collection('character_terminal_outcomes').find().toArray()
  assert.deepEqual(outcomes.map(({ _id, cause }) => [_id, cause]), [[runId, 'wear']])
  const [loot] = await world.collection('character_loot_outcomes').find(notInOrbit).toArray()
  assert.deepEqual([loot.reason, loot.frame.supportId, loot.items], ['death', shipId, { mineral: 1 }])
  await watching.see(({ self }) => self.loot?.[0].id === 'loot:' + runId)
  const broken = await podOf(world, podId)
  assert.deepEqual([broken.status, broken.power.durability, broken.power.failure.runId], ['disabled', 0, runId])

  assert.equal((await watching.ask(machine(watching, 'repair-module', { module: 'pod', minerals: 1 }))).status, 'accepted')
  await watching.see(() => modules(watching).pod.condition === 100)
  const { status, power } = await podOf(world, podId)
  assert.deepEqual([status, power.durability], ['functional', 6 * 86_400 * 60])
  // The pod works again, and its former occupant stays dead.
  assert.equal((await (await core.connect(await accounts[0].login())).ask({ kind: 'enter' })).result.kind, 'terminal')
  assert.equal(core.simulation.ready(), true)
})

test('a pod upgrade waits while someone is inside and never takes the pod from its character', options, async t => {
  const world = await online(t)
  let core = await world.start()
  const account = await world.account('Tinkerer')
  const owner = await newCharacter(core, account)
  const { shipId, podId, runId } = owner
  await prepare(world, owner, aboard(shipId, beside), { mineral: 4, biomass: 2 })
  let { client } = await come(core, account)
  assert.deepEqual(modules(client).pod, { condition: 1000, maximum: 1000, status: 'normal', levels: {} })
  const upgrade = { module: 'pod', property: 'durability', level: 1 }
  for (const values of [{ ...upgrade, level: 2 }, { ...upgrade, property: 'capacity' }]) {
    assert.equal((await client.ask(machine(client, 'upgrade-module', values))).status, 'rejected')
  }
  assert.equal((await client.ask(machine(client, 'upgrade-module', upgrade))).status, 'accepted')
  await world.elapse(core, 20)
  await client.see(() => modules(client).pod.upgrading?.progress > .3)
  assert.equal((await act(client, 'enter-pod', podId)).status, 'accepted')
  const { progress } = modules(client).pod.upgrading
  await world.elapse(core, 20)
  assert.ok(modules(client).pod.upgrading.progress - progress < .02)
  // Leaving in the middle of the work is as safe as ever, and the sleeper keeps the work waiting through a restart.
  await sleep(client)
  await world.elapse(core, 20)
  assert.equal(await core.close(), undefined)
  core = await world.start()
  ;({ client } = await come(core, account))
  assert.ok(Math.abs(modules(client).pod.upgrading.progress - progress) < .02)
  // Everything since the pod was entered cost it whole ticks.
  assert.equal(modules(client).pod.condition, 999)
  await client.ask({ kind: 'move', x: 1, y: 0 })
  await client.see(({ entities }) => Number(entities.find(({ id }) => id === runId).position.offsets[0]) > -2)
  await client.ask({ kind: 'move', x: 0, y: 0 })
  await world.elapse(core, 50)
  await client.see(() => modules(client).pod.levels.durability === 1)
  assert.deepEqual([modules(client).pod.condition, modules(client).pod.maximum], [999, 1500])
  assert.equal(core.simulation.ready(), true)
})
