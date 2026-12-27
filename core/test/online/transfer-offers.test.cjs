const assert = require('node:assert/strict')
const { test } = require('node:test')
const { act, newCharacter, prepare, run, walkRoute } = require('./cargo-fixture.cjs')
const { notInOrbit, online } = require('./fixture.cjs')
const { dueOffer } = require('../../dist/online/offers')

const options = { timeout: 120_000 }
const aboard = (shipId, position) => ({ kind: 'ship-local', supportId: shipId, position })
const berth = [-2.2, 0, .5], beside = [-1.2, 0, .5]

/** A host next to the pod of its Scout, a guest with a code, and what both of them see. */
async function setup(t, more = []) {
  const world = await online(t, { visibility: { distanceM: 200 } })
  let core = await world.start()
  const people = []
  for (const name of ['Host', 'Guest', ...more]) people.push(await newCharacter(core, await world.account(name)))
  const [host, guest] = people
  const enter = async person => {
    person.client = await core.connect(await person.account.login())
    await person.client.ask({ kind: 'enter' })
    await person.client.see(({ self }) => self?.cargo)
  }
  await prepare(world, host, aboard(host.shipId, beside))
  const issue = async () => { guest.code = (await guest.client.ask({ kind: 'issue-transfer-code' })).result.code }
  const review = (proposalId, decision) => guest.client.ask({ kind: 'review-transfer', proposalId, decision })
  const move = (proposalId, operationId) => guest.client.ask({ kind: 'commit-transfer', proposalId }, operationId)
  /** Offer the pod, and let the guest agree. */
  const offer = async () => {
    const { result } = await host.client.ask({ kind: 'submit-transfer', podId: host.podId, code: guest.code })
    assert.equal(result.kind, 'pending')
    const { proposalId } = result.request, expiresAt = String(result.expiresAt)
    await guest.client.see(({ self }) => self?.transferRequest?.proposalId === proposalId)
    await host.client.see(({ self }) => self?.podOffer?.proposalId === proposalId)
    assert.deepEqual(guest.client.last().self.transferRequest, { proposalId, expiresAt })
    const { confirm, ...shown } = host.client.last().self.podOffer
    assert.deepEqual(shown, { proposalId, podId: host.podId, expiresAt })
    assert.equal((await review(proposalId, 'approve')).result.kind, 'approved')
    return { proposalId, confirm }
  }
  const stored = () => world.collection('transfer_invitations').findOne({ _id: guest.runId })
  /** Nobody asked, and yet neither side sees the offer any more. It moved nothing, and the code still works. */
  const ended = async ({ proposalId }, sees = [host, guest], swept = true) => {
    for (const { client } of sees) await client.see(({ self }) => self && !self.transferRequest && !self.podOffer)
    if (guest.client.last()?.self) {
      assert.equal((await review(proposalId, 'approve')).result.kind, 'unavailable')
      assert.equal((await move(proposalId)).status, 'rejected')
    }
    // The record of a guest that left the world stays until the next offer replaces it. Nothing can come of it.
    const { status, proposal } = await stored()
    assert.deepEqual([status, !swept || proposal === undefined], ['issued', true])
    assert.equal(await world.collection('character_loot_outcomes').countDocuments(notInOrbit), 0)
    assert.equal(core.simulation.ready(), true)
  }
  const holder = async podId => (await world.collection('spawn_bindings').findOne({ podId, active: true }))?.runId
  return { world, people, host, guest, enter, issue, offer, review, move, ended, stored, holder, core: () => core,
    restart: async () => { assert.equal(await core.close(), undefined); core = await world.start() } }
}

test('an offer ends by itself after 60 seconds, or earlier with its code', options, async t => {
  const { world, host, guest, enter, issue, offer, move, ended, holder, core } = await setup(t)
  await enter(host)
  await enter(guest)
  await issue()
  const first = await offer()
  await world.elapse(core(), 50)
  assert.equal(guest.client.last().self.transferRequest.proposalId, first.proposalId)
  await world.elapse(core(), 11)
  await ended(first)

  // The code has ten seconds left when the last offer is made.
  await world.collection('transfer_invitations').updateOne({ _id: guest.runId }, { $set: { expiresAt: new Date(Date.parse((await offer(), guest.client.last().self.transferRequest.expiresAt)) + 1000) } })
  await world.elapse(core(), 45)
  assert.ok(guest.client.last().self.transferRequest)
  await world.elapse(core(), 16)
  await ended({ proposalId: 'gone' })
  assert.deepEqual([await holder(host.podId), await holder(guest.podId)], [host.runId, guest.runId])

  // A committed transfer is no expired offer, and repeating it reports the same outcome.
  await issue()
  assert.deepEqual(guest.client.last().self.cargo.items, { 'gathering-tool': 1 })
  const agreed = await offer(), moved = await move(agreed.proposalId, 'move')
  assert.equal(moved.result.kind, 'transferred')
  await host.client.see(({ self }) => !self.podOffer && self.podId === undefined)
  // Everything stayed where the guest left from, also the tool. Nobody gets a second one.
  await guest.client.see(({ self }) => self?.cargo && !Object.keys(self.cargo.items).length)
  assert.equal((await act(guest.client, 'equip-tool', 'gathering-tool')).status, 'rejected')
  assert.deepEqual((await move(agreed.proposalId, 'move')).result, moved.result)
  assert.equal(await holder(host.podId), guest.runId)
})

test('an offer ends as soon as somebody it depends on walks off, loses the connection or gives up the code', options, async t => {
  const { host, guest, enter, issue, offer, ended, review, core, restart, world } = await setup(t)
  await enter(host)
  await enter(guest)
  await issue()
  // The guest may walk anywhere meanwhile.
  const walked = await offer()
  await guest.client.ask({ kind: 'move', x: 1, y: 0 })
  await world.elapse(core(), 2)
  assert.ok(host.client.last().self.podOffer)
  await host.client.ask({ kind: 'walk-to', frameId: 'ship:' + host.shipId, x: .7, y: 4.25 })
  await ended(walked)
  assert.equal(await walkRoute(host.client, 'ship:' + host.shipId, [-.9, 1.4]), 'arrived')

  const rejected = await offer()
  assert.equal((await review(rejected.proposalId, 'reject')).result.kind, 'rejected')
  await ended(rejected)

  const dropped = await offer()
  host.client.ws.close()
  await ended(dropped, [guest])
  await enter(host)
  await ended(dropped)

  const left = await offer()
  guest.client.ws.close()
  await host.client.see(({ self }) => !self.podOffer)
  await enter(guest)
  await ended(left, [host, guest], false)

  // A new code replaces the old one, and the offer with it.
  const replaced = await offer()
  await issue()
  await ended(replaced)

  const stopped = await offer()
  await restart()
  await enter(host)
  await enter(guest)
  await ended(stopped, [host, guest], false)
  await offer()
})

test('an offer ends when the pod changes hands or its sleeper returns', options, async t => {
  const { world, people, host, guest, enter, issue, offer, ended, core } = await setup(t, ['Other'])
  const other = people[2]
  await prepare(world, other, aboard(host.shipId, beside))
  await enter(host)
  await enter(guest)
  await enter(other)
  await issue()
  const claimed = await offer()
  assert.equal((await act(other.client, 'enter-pod', host.podId)).result.claimed, true)
  await ended(claimed)

  // The other one sleeps in the pod now. The owner confirms its death once, and sees that it did.
  const { result: { confirmationId } } = await other.client.ask({ kind: 'prepare-logout' })
  assert.equal((await other.client.ask({ kind: 'confirm-logout', confirmationId })).result.kind, 'safe-logout')
  other.client.ws.close()
  await host.client.see(({ self }) => self.pod?.state === 'foreign')
  const sleeping = await offer()
  assert.deepEqual(sleeping.confirm, { runId: guest.runId, offlineRunId: other.runId })
  assert.equal((await host.client.ask({ kind: 'confirm-transfer-death', proposalId: sleeping.proposalId, ...sleeping.confirm })).result.kind, 'confirmed')
  await host.client.see(({ self }) => self.podOffer && !self.podOffer.confirm)
  await enter(other)
  await ended(sleeping)
  assert.equal((await run(world, other.runId)).status, 'alive')
})

test('an offer is looked at again only when something changed that it depends on', () => {
  const person = (runId, value = {}) => ({ runId, fence: 1, presenceRevision: 1, sessionId: 's:' + runId, frame: aboard('ship', beside), ...value })
  const offer = { proposalId: 'p', expiresAt: '2026-01-01T00:00:00.000Z', expiresAtTick: '3600', hostRunId: 'host', podId: 'pod', shipId: 'ship' }
  const world = ({ host = {}, guest = {}, power = {}, occupant, storage = 1, assigned = { host: { podId: 'pod' } }, others = [] }, witness) => ({
    avatars: Object.fromEntries([person('host', host), person('guest', { frame: aboard('away', beside), transferRequest: { ...offer, ...(witness && { witness }) }, ...guest }), ...others].map(avatar => [avatar.runId, avatar])),
    machines: { ship: { machines: { pod: { power: { podId: 'pod', operational: true, ...power }, ...(occupant && { occupant }) } } } },
    storage: { host: [{ shipId: 'ship', revision: storage }] }, cargo: {}, assigned })
  const { witness } = dueOffer(world({}), 1, '10')
  const due = (change, tick = '10') => dueOffer(world(change, witness), 1, tick)
  assert.equal(due({}), undefined)
  assert.equal(due({}, '3599'), undefined)
  assert.equal(due({}, '3600').expired, true)
  assert.equal(due({ others: [person('other')] }), undefined)
  for (const change of [{ power: { operational: false } }, { storage: 2 }, { assigned: { other: { podId: 'pod' } } }, { assigned: {} }, { host: { damagedAt: '9' } }, { guest: { damagedAt: '9' } },
    { host: { sessionId: 'again' } }, { host: { grace: { expiresAtTick: '99' } } }, { host: { frame: aboard('ship', [.7, 0, 4.25]) } }, { occupant: { presence: 'offline', runId: 'host' } },
    { others: [person('other', { frame: aboard('ship', berth) })] }]) assert.equal(due(change)?.expired, false, JSON.stringify(change))
})
