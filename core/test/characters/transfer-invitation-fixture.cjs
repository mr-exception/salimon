const { randomBytes } = require('node:crypto')
const { startPodPower } = require('../../dist/characters/pod-power.js')
const { startingResourceInventory } = require('../../dist/crafting/resourceInventory.js')
const { openTransferInvitations } = require('../../dist/characters/transfer-invitation.js')
const { command, frame } = require('./fixture.cjs')
const { context, ports, setup } = require('./safe-logout-fixture.cjs')

function party(letter, id, tick = '4000') {
  return { ...context(id, letter === 'a' ? 'active-session' : 'active-' + letter, tick),
    accountId: 'account-' + letter, actorId: 'actor-' + letter }
}

async function setupTransfer(t, hostRegion = 'outpost') {
  const env = await setup(t)
  const { db, safe, runs } = env
  const secret = randomBytes(32)
  let millis = Date.now()
  const clock = { now: () => new Date(millis) }
  const advance = ms => { millis += ms }
  const flags = { physical: null, accessRevision: 0, combat: null, damage: null }
  const owners = {
    ...ports(db),
    async authorizeRelatedRegion(regionId, request, session) {
      return (await db.collection('fixture_owner').updateOne({ _id: regionId, fence: request.tick.fence },
        { $inc: { advances: 1 } }, { session })).modifiedCount === 1
    },
    async assignAccess() {
      return { physicalOccupantRunId: flags.physical, revision: flags.accessRevision, hostName: 'Host', shipName: 'Scout' }
    },
    async combat(run) {
      return { active: flags.combat === run._id, lastDamageTick: flags.damage }
    },
  }
  async function seed(letter, { attach = true, offline = false, regionId = 'outpost', items = {} } = {}) {
    const runId = 'run-' + letter, shipId = 'ship-' + letter, podId = 'pod-' + letter
    const accountId = 'account-' + letter
    const deadline = new Date(Date.now() + 24 * 3600000)
    await db.collection('accounts').insertOne({ _id: accountId, status: 'active', verificationDeadline: deadline })
    await db.collection('sessions').insertOne({ _id: 'active-' + letter, accountId, expiresAt: deadline })
    await db.collection('fixture_owner').updateOne({ _id: regionId }, { $setOnInsert: { fence: 1, advances: 0 } }, { upsert: true })
    await runs.execute({ ...command('seed', accountId), regionId }, async records => {
      const run = await records.createRun({ id: runId, ownedShipId: shipId,
        frame: { ...frame('planet-fixed', 'landing'), regionId }, inventory: { ...startingResourceInventory(), items } })
      const pod = await records.createPod(podId, shipId, { ...frame('ship-local', shipId), regionId },
        startPodPower(podId, { watts: 2, priority: 1, maximumDurability: 10, wearPerTick: 1 }))
      if (attach) await records.bind(run, pod)
      await db.collection('fixture_flags').insertOne({ _id: podId, occupant: runId }, { session: records.session })
      return { runId }
    })
    await safe.admit({ ...party(letter, 'admit'), regionId }, runId, null)
    if (offline) {
      const request = { runId, podId, presenceRevision: 0 }
      const prepared = await safe.prepare({ ...party(letter, 'prepare'), regionId }, request)
      await safe.confirm({ ...party(letter, 'confirm'), regionId }, request, prepared.confirmationId, true)
    }
  }
  const deadline = new Date(Date.now() + 24 * 3600000)
  await db.collection('accounts').updateOne({ _id: 'account-a' }, { $set: { verificationDeadline: deadline } })
  await db.collection('sessions').updateOne({ _id: 'active-session' }, { $set: { expiresAt: deadline } })
  await safe.admit(party('a', 'admit'), 'run-a', null)
  await seed('b', { attach: false, regionId: hostRegion })
  const newInvitations = () => openTransferInvitations(db, owners, secret, clock)
  return { ...env, clock, advance, flags, owners, seed, secret, newInvitations, invitations: newInvitations() }
}

module.exports = { party, setupTransfer }
