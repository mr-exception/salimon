const assert = require('node:assert/strict')
const { test } = require('node:test')
const { settings } = require('./fixture.cjs')
const { accepted, begin, deployment, entity, walk } = require('./readiness-fixture.cjs')

/** After a kill, the next Core waits until the lease of the last one has ended. */
const leaseS = settings.simulation.leaseMs / 1000 + 5

/** Players act only through the public HTTP and gameplay protocol of the compiled Core. Only its clock is moved. */
test('a signed-in player flies freely, and the queue flies once and to the same end through kills of Core, while another player looks on', { timeout: 180_000 }, async t => {
  const world = await deployment(t, { simulation: { ...settings.simulation, tickDebt: 86_400 * 60 },
    clock: { ...settings.clock, maxSampleAgeMs: 30_000, maxUncertaintyMs: 30_000 } }, { advancing: true })
  let core = await world.start()
  const people = []
  for (const name of ['Pilot', 'Watcher']) {
    await world.register(name)
    const session = await world.signIn(name), client = await world.join(session)
    people.push({ session, client, ...await begin(client) })
  }
  const [pilot, watcher] = people, ship = () => pilot.client.last().self?.ship, queue = () => ship()?.autopilot
  const until = async (ready, label, stepS = 5) => {
    for (let steps = 0; !ready() && steps < 120; steps++) await core.advance(stepS)
    assert.ok(ready(), label)
  }
  async function kill(downtimeS = leaseS) {
    core = await world.relaunch(core, people, 'SIGKILL', Math.max(leaseS, Math.ceil(downtimeS)))
    for (const { client } of people) {
      assert.equal((await client.ask({ kind: 'enter' })).result.kind, 'reconnected')
      await client.see(({ self }) => self)
    }
    await accepted(pilot.client, { kind: 'interact', action: 'sit', targetId: pilot.shipId + ':cockpit' })
    await pilot.client.see(ship)
  }
  const flight = (person = pilot) => entity(person.client, pilot.shipId)?.flight
  const fly = async intent => {
    const result = await accepted(pilot.client, { ...intent, ...(intent.kind === 'queue-free' ? { queueRevision: queue()?.revision ?? '0' } : { shipRevision: ship().revision }) })
    await pilot.client.see(() => result.queueRevision ? queue()?.revision === result.queueRevision : ship().revision === result.shipRevision)
    return result
  }

  await walk(core, pilot.client, 'ship:' + pilot.shipId, [0, 4.6])
  await accepted(pilot.client, { kind: 'interact', action: 'close', targetId: pilot.shipId + ':entry' })
  await walk(core, pilot.client, 'ship:' + pilot.shipId, [.9, -3.6])
  await accepted(pilot.client, { kind: 'interact', action: 'sit', targetId: pilot.shipId + ':cockpit' })
  await kill((await fly({ kind: 'start-flight', program: 'takeoff' })).seconds)
  await until(() => flight()?.status === 'orbit', 'orbit')

  // The kills lose the live world, but no accepted request, and nothing is flown or paid twice.
  const frame = { kind: 'orbit' }, startJ = ship().chargeJ, startTick = pilot.client.last().tick
  await fly({ kind: 'start-free', program: { kind: 'orient', frame, direction: [0, 0, 1] } })
  const queued = []
  for (const program of [{ kind: 'orient', frame, direction: [1, 0, 0] }, { kind: 'burn', mode: 'ahead', percent: 10, ticks: 1200 }, { kind: 'coast', ticks: 3600 }]) queued.push((await fly({ kind: 'queue-free', program, start: 'next' })).id)
  await kill()
  assert.deepEqual([...queue().outcomes, ...queue().active ? [queue().active] : [], ...queue().queue].map(({ id }) => id).slice(-3), queued)
  await until(() => queue().active?.program.kind === 'burn', 'burn', 1)
  await kill()
  await until(() => queue().outcomes.length === 4, 'the whole queue')
  const { outcomes, active, held } = queue()
  assert.deepEqual([outcomes.map(({ program, why }) => [program.kind, why]), active, held], [[['orient', 'done'], ['orient', 'done'], ['burn', 'done'], ['coast', 'done']], undefined, undefined])
  assert.deepEqual(outcomes.slice(1).map(({ id }) => id), queued)
  assert.ok(Math.abs(outcomes[2].usedJ - 4e7) < 1e4)
  const usedJ = outcomes.reduce((sum, { usedJ }) => sum + usedJ, 0), spentJ = startJ - ship().chargeJ
  // Ship systems draw 5 kW, and nothing while Core is down.
  assert.ok(spentJ >= usedJ - 5 && spentJ <= usedJ + 5000 * Number(BigInt(pilot.client.last().tick) - BigInt(startTick)) / 60, `${spentJ} ${usedJ}`)
  assert.equal(flight().status, 'drifting')
  // The other one is on the ground and learns nothing about it.
  assert.ok(!queued.some(id => JSON.stringify(watcher.client.last()).includes(id)))

  const home = await fly({ kind: 'start-free', program: { kind: 'capture' } })
  await kill(home.seconds / 2)
  assert.equal(flight().status, 'capture')
  await kill(home.seconds / 2)
  await until(() => flight().status === 'orbit', 'the default orbit')
  const landing = await fly({ kind: 'start-flight', program: 'landing' })
  await kill(landing.seconds)
  await until(() => !flight(), 'the landing')
})
