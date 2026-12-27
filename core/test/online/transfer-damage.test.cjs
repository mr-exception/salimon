const assert = require('node:assert/strict')
const { test } = require('node:test')
const { newCharacter, prepare, run } = require('./cargo-fixture.cjs')
const { notInOrbit, online } = require('./fixture.cjs')
const { freshSurvival, METER } = require('../../dist/survival/survival')

const ration = 'ration:v1'
/** Food for some seconds of the three hours that a full stomach lasts. */
const foodFor = seconds => Math.round(METER * seconds / (3 * 3600))

test('nobody who lost health in the last minute gives or takes a pod, also after both agreed and after a restart', { timeout: 120_000 }, async t => {
  const world = await online(t, { visibility: { distanceM: 200 } })
  let core = await world.start()
  const [host, guest] = [await newCharacter(core, await world.account('Host')), await newCharacter(core, await world.account('Guest'))]
  const condition = ({ runId }, vitals) => world.collection('characters').updateOne({ _id: runId }, { $set: { vitals: { ...freshSurvival(), ...vitals } } })
  await prepare(world, host, { kind: 'ship-local', supportId: host.shipId, position: [-1.2, 0, .5] }, { [ration]: 1 })
  await prepare(world, guest, {}, { [ration]: 1 })
  await condition(host, { hunger: 0, starvationTicks: 590 })
  await condition(guest, { hunger: foodFor(95) })
  const enter = async person => {
    person.client = await core.connect(await person.account.login())
    await person.client.ask({ kind: 'enter' })
    await person.client.see(({ self }) => self?.cargo)
  }
  const health = ({ client }) => client.last().self.vitals.health
  const eat = ({ client }) => client.ask({ kind: 'eat', itemId: ration, carriedRevision: client.last().self.cargo.revision })
  const { runId } = guest
  await enter(host)
  await enter(guest)
  const { result: { code } } = await guest.client.ask({ kind: 'issue-transfer-code' })
  const offer = async () => (await host.client.ask({ kind: 'submit-transfer', podId: host.podId, code })).result
  const agree = async ({ kind, request }) => {
    assert.equal(kind, 'pending')
    const { proposalId } = request
    assert.equal((await guest.client.ask({ kind: 'review-transfer', proposalId, decision: 'approve' })).result.kind, 'approved')
    return () => guest.client.ask({ kind: 'commit-transfer', proposalId })
  }

  // The host starves.
  await host.client.see(() => health(host) === 199)
  assert.equal((await offer()).kind, 'unavailable')
  assert.equal((await eat(host)).status, 'accepted')
  await world.elapse(core, 40)
  assert.equal((await offer()).kind, 'unavailable')
  await world.elapse(core, 21)
  const move = await agree(await offer())

  // The guest loses health after both agreed.
  await world.elapse(core, 45)
  await guest.client.see(() => health(guest) < 200)
  // Both stop seeing the offer without another request.
  await host.client.see(({ self }) => !self.podOffer)
  await guest.client.see(({ self }) => !self.transferRequest)
  const before = await run(world, runId)
  assert.equal((await move()).status, 'rejected')
  assert.deepEqual(await run(world, runId), before)
  assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 0)
  assert.equal((await world.collection('transfer_invitations').findOne({ _id: runId })).status, 'issued')
  assert.equal((await world.collection('spawn_bindings').findOne({ podId: host.podId, active: true })).runId, host.runId)
  assert.equal((await eat(guest)).status, 'accepted')

  // Neither a restart nor another visit forgets it. The code still works once the minute is over.
  assert.equal(await core.close(), undefined)
  core = await world.start()
  await enter(host)
  await enter(guest)
  assert.equal((await offer()).kind, 'unavailable')
  assert.equal((await guest.client.ask({ kind: 'leave' })).status, 'accepted')
  assert.ok((await run(world, runId)).damagedAt)
  await guest.client.ask({ kind: 'enter' })
  await guest.client.see(({ self }) => self?.cargo)
  assert.equal((await offer()).kind, 'unavailable')
  await world.elapse(core, 61)
  assert.equal((await (await agree(await offer()))()).result.kind, 'transferred')
})
