const { validateCarriedStock } = require('../../dist/characters/provisioning.js')
const { startPodPower } = require('../../dist/characters/pod-power.js')
const { openSafeLogout } = require('../../dist/characters/safe-logout.js')
const { startingResourceInventory } = require('../../dist/crafting/resourceInventory.js')
const { freshEquipment } = require('../../dist/crafting/equipment.js')
const { command, fixture, frame } = require('./fixture.cjs')
const { fixturePorts, catalog } = require('./pod-binding-fixture.cjs')
const { openPodBinding } = require('../../dist/characters/pod-binding.js')

function context(id, sessionId = 'active-session', tick = '2') {
  const { intent, ...request } = command(id)
  return { ...request, sessionId, tick: { fence: 1, tick } }
}

function ports(db) {
  return {
    ...fixturePorts(db),
    async atAssignedPod(run, pod, context, session) {
      return !!await db.collection('fixture_flags').findOne({ _id: pod._id, occupant: run._id }, { session })
    },
    async forecastInputs() {
      return { power: { version: 1, revision: 0, capacityQ: 10, freeQ: 4, safetyTargetQ: 0, safetyQ: 0, reservations: [] },
        loads: [], phases: [{ ticks: 10, other: [] }], warningReserveQ: 0 }
    },
    async podSpawn(run, pod, context, session) {
      const flags = await db.collection('fixture_flags').findOne({ _id: pod._id }, { session })
      return flags?.blocked ? null : pod.frame
    },
  }
}

async function setup(t) {
  const env = await fixture(t, validateCarriedStock)
  const { db, runs } = env
  const safe = openSafeLogout(db, ports(db))
  const pods = openPodBinding(db, { ...ports(db), lockPresence: safe.lockPresence }, catalog)
  const accountId = 'account-a', runId = 'run-a', podId = 'pod-a', shipId = 'ship-a'
  const deadline = new Date(Date.now() + 3600000)
  await db.collection('accounts').insertOne({ _id: accountId, status: 'active', verificationDeadline: deadline })
  await db.collection('sessions').insertMany(['active-session', 'replacement-session'].map(_id =>
    ({ _id, accountId, expiresAt: deadline })))
  await runs.execute(command('seed'), async records => {
    const run = await records.createRun({ id: runId, ownedShipId: shipId, frame: frame('planet-fixed', 'landing'),
      inventory: { ...startingResourceInventory(), items: { mineral: 2 }, equipment: freshEquipment() } })
    const pod = await records.createPod(podId, shipId, frame('ship-local', shipId),
      startPodPower(podId, { watts: 2, priority: 1, maximumDurability: 10, wearPerTick: 1 }))
    await records.bind(run, pod)
    await db.collection('characters').updateOne({ _id: runId },
      { $set: { primaryItems: [{ id: 'protected-a', runId, definitionId: 'fixture-only' }] } }, { session: records.session })
    return { runId }
  })
  const flags = fields => db.collection('fixture_flags').updateOne({ _id: podId }, { $set: fields }, { upsert: true })
  await flags({ occupant: runId })
  return { ...env, safe, pods, runId, podId, flags, request: { runId, podId, presenceRevision: 0 } }
}

module.exports = { context, ports, setup }
