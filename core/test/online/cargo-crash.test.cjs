const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { gameplayPath } = require('../../dist/gameplay-network/protocol')
const { beside, biomass, gather, inBay, move, newCharacter, prepare, removed, run, tool } = require('./cargo-fixture.cjs')
const { briefLease, connect, database, entryPoint, settings, until } = require('./fixture.cjs')

test('killing Core while two players mine and move items never loses, repeats or reverts an item', { timeout: 120_000 }, async t => {
  const env = await database(t)
  const { port, start } = await entryPoint(env, { simulation: { ...settings.simulation, ...briefLease } })
  const core = { connect: token => connect(`ws://127.0.0.1:${port}${gameplayPath}`, token) }
  let process = await start()
  const people = []
  for (const name of ['Porter', 'Miner']) people.push(await newCharacter(core, await env.account(name)))
  const [porter, miner] = people
  const { shipId } = porter
  await prepare(env, porter, inBay(shipId), { mineral: 5 })
  await prepare(env, miner, await beside(biomass, 1), tool)

  /** What acknowledged transfers add up to. */
  const expected = { carried: 5, stored: 0, revision: 0 }
  const settle = ({ direction, count }, { result }) => {
    expected.carried += direction === 'take' ? count : -count
    expected.stored += direction === 'take' ? -count : count
    assert.equal(result.carriedRevision, String(++expected.revision))
    assert.equal(result.storedRevision, String(expected.revision))
  }
  const agrees = ({ self }) => self?.storage && self.cargo.revision === String(expected.revision) &&
    self.storage[0].revision === String(expected.revision)
  const check = ({ self: { cargo, storage: [stored] } }) =>
    assert.deepEqual([cargo.items.mineral ?? 0, stored.items.mineral ?? 0], [expected.carried, expected.stored])

  let unanswered
  let shown = 0
  // One kill lands as the last transfer arrives, one while it settles and one after it has committed.
  for (const moment of ['sent', 'settling', 'committed', null]) {
    for (const person of people) assert.ok(['admitted', 'reconnected'].includes((await person.client.ask({ kind: 'enter' })).result.kind))
    const { client } = porter
    if (unanswered) {
      const { intent, operationId } = unanswered
      const answer = await client.ask(intent, operationId)
      assert.equal(answer.status, 'accepted')
      settle(intent, answer)
      // A second retry after the restart still reports the same single outcome.
      assert.deepEqual((await client.ask(intent, operationId)).result, answer.result)
    }
    check(await client.see(agrees) && client.last())

    // Every item a client was shown is still there, and no gram appeared or vanished.
    await miner.client.see(({ self }) => self?.cargo)
    const { cargo } = miner.client.last().self
    const mined = cargo.items.biomass ?? 0
    const { carried } = await run(env, miner.runId)
    assert.deepEqual([carried.revision, carried.inventory.items.biomass ?? 0], [mined, mined])
    assert.ok(mined >= shown, `${mined} of ${shown} items survived`)
    assert.equal(await removed(env, biomass), 500 * mined)
    assert.equal(miner.client.last().entities.find(({ id }) => id === biomass).deposit.remaining, 30 - mined)
    if (!moment) break

    await gather(miner.client, biomass)
    for (let step = 0; step < 4; step++) {
      const intent = move(client, expected.carried > 2 ? 'store' : 'take', 1 + step % 2)
      const answer = await client.ask(intent)
      assert.equal(answer.status, 'accepted')
      settle(intent, answer)
      check(await client.see(agrees) && client.last())
    }
    await miner.client.see(({ self }) => (self.cargo.items.biomass ?? 0) >= mined + 2)
    unanswered = { intent: move(client, expected.carried > 2 ? 'store' : 'take', 2), operationId: randomUUID() }
    void client.ask(unanswered.intent, unanswered.operationId).catch(() => {})
    const revision = async () => (await run(env, porter.runId)).carried.revision
    if (moment === 'settling') await delay(15)
    if (moment === 'committed') await until(async () => await revision() > expected.revision)
    assert.ok(process.child.kill('SIGKILL'))
    assert.deepEqual(await process.exited, [null, 'SIGKILL'])
    await Promise.all(people.map(person => person.client.closed))
    shown = miner.client.last().self.cargo.items.biomass

    await env.endAbandonedTransactions()
    await until(async () => (await env.db.collection('simulation_metadata').findOne({ _id: 'universe' })).expiresAt < new Date())
    process = await start()
    for (const person of people) person.client = await until(async () => core.connect(await person.account.login()).catch(() => null))
  }
})
