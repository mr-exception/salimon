const { validateCarriedStock } = require('../../dist/characters/provisioning.js')
const { startPodPower, settlePodPowerTick } = require('../../dist/characters/pod-power.js')
const { openPodBinding } = require('../../dist/characters/pod-binding.js')
const { registerPrimaryItems } = require('../../dist/crafting/primaryItems.js')
const { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } = require('../../dist/crafting/catalog.js')
const { startingResourceInventory } = require('../../dist/crafting/resourceInventory.js')
const { freshEquipment } = require('../../dist/crafting/equipment.js')
const { frame, command } = require('./fixture.cjs')

const catalog = registerPrimaryItems({ 'fixture-only': { classification: 'primary', name: 'Test' } }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
const rating = { watts: 2, priority: 1, maximumDurability: 10, wearPerTick: 1 }

function fixturePorts(db) {
  return {
    async authorize(request, session) {
      if (request.actorId !== request.accountId.replace('account', 'actor')) return false
      return (await db.collection('fixture_owner').updateOne({ _id: request.regionId, fence: request.tick.fence },
        { $inc: { advances: 1 } }, { session })).modifiedCount === 1
    },
    async validateFrame(position) { return position.supportId !== 'unknown' },
    async lockPresence(run, session) {
      return db.collection('fixture_presence').findOneAndUpdate({ _id: run._id },
        { $inc: { lock: 1 } }, { session, returnDocument: 'after' })
    },
    async verifyInteraction(action, pod, actor, tick, session) {
      const flags = await db.collection('fixture_flags').findOne({ _id: action.podId }, { session })
      if (flags?.unreachable || (action.kind === 'destroyed' && flags?.noDestruction)) return null
      return { physicalOccupantRunId: flags?.physicalOccupantRunId ?? null }
    },
    async settlePower(pod, assigned, tick, session) {
      const flags = await db.collection('fixture_flags').findOne({ _id: pod._id }, { session })
      if (flags?.outage) return null
      const freeQ = flags?.freeQ ?? 0
      const charge = { version: 1, revision: 0, capacityQ: 10, freeQ, safetyTargetQ: 0, safetyQ: 0, reservations: [] }
      const result = settlePodPowerTick(charge, [{ pod: pod.power, occupant: assigned }], [],
        { maxWatts: 0, availableQ: 0 }, { previous: String(BigInt(tick.tick) - 1n), tick: tick.tick })
      await db.collection('fixture_power').updateOne({ _id: pod._id }, { $set: { freeQ: result.allocation.state.freeQ } },
        { session, upsert: true })
      const [outcome] = result.outcomes
      return { pod: outcome.load.pod, failure: outcome.failure }
    },
    async validateLoot(run, loot, tick, session) {
      const flag = await db.collection('fixture_flags').findOne({ _id: run._id }, { session })
      return flag?.noLoot ? null : { frame: run.frame, proofId: 'fixture-loot-proof' }
    },
  }
}

async function setup(t, fixture) {
  const env = await fixture(t, validateCarriedStock)
  const { db, runs } = env
  const pods = openPodBinding(db, fixturePorts(db), catalog)
  async function seed(letter, presence, withLoot = false) {
    const shipId = 'ship-' + letter
    const id = 'run-' + letter
    await runs.execute(command('seed', 'account-' + letter), async records => {
      const run = await records.createRun({ id, ownedShipId: shipId, frame: frame('planet-fixed', 'landing'),
        inventory: { ...startingResourceInventory(), ...(withLoot && { items: { mineral: 2 }, equipment: freshEquipment() }) } })
      const podId = 'pod-' + letter
      const pod = await records.createPod(podId, shipId, frame('ship-local', shipId), startPodPower(podId, rating))
      await records.bind(run, pod)
      await db.collection('fixture_presence').insertOne({ _id: id, state: presence, revision: 0 }, { session: records.session })
      if (withLoot) await db.collection('characters').updateOne({ _id: id },
        { $set: { primaryItems: [{ id: 'protected-' + letter, runId: id, definitionId: 'fixture-only' }] } }, { session: records.session })
      return { id }
    })
  }
  async function action(kind, letter) {
    const podId = 'pod-' + letter
    return { kind, podId, expectedPodRevision: (await db.collection('stasis_pods').findOne({ _id: podId })).revision }
  }
  function context(id, letter = 'a', tick = '2') {
    const { intent, ...request } = command(id, 'account-' + letter)
    return { ...request, tick: { fence: 1, tick } }
  }
  const active = query => db.collection('spawn_bindings').findOne({ ...query, active: true })
  const flags = (_id, fields) => db.collection('fixture_flags').updateOne({ _id }, { $set: fields }, { upsert: true })
  const setPresence = (_id, state) => db.collection('fixture_presence').updateOne({ _id }, { $set: { state }, $inc: { revision: 1 } })
  return { ...env, pods, seed, action, context, active, flags, setPresence }
}

module.exports = { fixturePorts, catalog, setup }
