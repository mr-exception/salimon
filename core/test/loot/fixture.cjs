const { openLootRecovery } = require('../../dist/loot/physical-recovery.js')
const { openUnsafeLogout } = require('../../dist/characters/unsafe-logout.js')
const { openPresence } = require('../../dist/characters/presence.js')
const { startingResourceInventory } = require('../../dist/crafting/resourceInventory.js')
const { command, frame } = require('../characters/fixture.cjs')
const { catalog } = require('../characters/pod-binding-fixture.cjs')
const { context, ports, setup } = require('../characters/safe-logout-fixture.cjs')

const openSpace = { ...frame('open-space', 'orbit'), velocity: [60, 0, 0], angularVelocity: [0, 0, 0],
  orientation: [0, 0, 0, 1], gravityModelId: 'constant-fixture-gravity' }

function recovery(db, retention) {
  return openLootRecovery(db, {
    ...ports(db),
    retention,
    async resolveReach(run, loot, ctx, session, mode) {
      const owner = await db.collection('fixture_owner').findOne({ _id: ctx.regionId, fence: ctx.tick.fence }, { session })
      if (!owner || ctx.tick.tick !== '62' || (mode === 'take' && !session.inTransaction())) return null
      const { frame: anchor } = loot
      const pose = (value, birth) => {
        if (value.kind === 'planet-fixed') return value.position.map((p, i) => i === 1 ? p + 10 : p)
        if (value.kind === 'ship-local') return value.position.map((p, i) => i === 0 ? p + 104 : p)
        if (!birth) return value.position
        const elapsed = Number(BigInt(ctx.tick.tick) - BigInt(birth.tick)) / 60
        return value.position.map((p, i) => p + elapsed * value.velocity[i] - (i === 1 ? elapsed * elapsed / 2 : 0))
      }
      const target = pose(anchor, loot.tick)
      const player = pose(run.frame)
      if (run.frame.kind !== anchor.kind || run.frame.supportId !== anchor.supportId ||
          Math.hypot(...target.map((p, i) => p - player[i])) > 2) return null
      return { tick: ctx.tick, frame: { ...anchor, position: anchor.kind === 'open-space' ? target : anchor.position } }
    },
  })
}

async function makeLoot(t, departure = frame('planet-fixed', 'landing')) {
  const env = await setup(t)
  const { db, safe, runs } = env
  await safe.admit(context('initial'), 'run-a', null)
  const exit = openUnsafeLogout(db, { ...ports(db), async departure(_run, _presence, tick) {
    return { frame: departure, proofId: 'loot-test', tick }
  } }, catalog)
  const result = await exit(context('drop'), { runId: 'run-a', presenceRevision: 0, carriedRevision: 0 })
  const lootId = result.lootId

  async function recipient(id, location, stock = {}) {
    const runId = 'run-' + id
    const accountId = 'account-' + id
    const sessionId = 'session-' + id
    const deadline = new Date(Date.now() + 3600000)
    await db.collection('accounts').insertOne({ _id: accountId, status: 'active', verificationDeadline: deadline })
    await db.collection('sessions').insertOne({ _id: sessionId, accountId, expiresAt: deadline })
    await runs.execute(command('seed', accountId), async records => {
      const run = await records.createRun({ id: runId, ownedShipId: 'ship-' + id, frame: location,
        inventory: { ...startingResourceInventory(), ...stock } })
      await openPresence(db).change(run, null, { state: 'online', sessionId }, records.session)
      return { runId }
    })
    return {
      ctx: operationId => { const { intent, ...base } = command(operationId, accountId)
        return { ...base, sessionId, tick: { ...base.tick, tick: '62' } } },
      query: { lootId, runId, presenceRevision: 0 },
      request: { lootId, runId, presenceRevision: 0, carriedRevision: 0, lootRevision: 0 },
    }
  }
  return { ...env, lootId, recipient }
}

module.exports = { openSpace, recovery, makeLoot }
