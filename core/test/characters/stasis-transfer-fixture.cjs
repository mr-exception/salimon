const { MongoClient } = require('mongodb')
const { openStasisTransfer } = require('../../dist/characters/stasis-transfer.js')
const { localAuthMongoUri, requireLocalReplicaPrimary } = require('../local-auth-mongo.cjs')
const { catalog } = require('./pod-binding-fixture.cjs')
const { ports } = require('./safe-logout-fixture.cjs')

function transferPorts(db, state = {}) {
  return {
    ...ports(db),
    async authorizeRelatedRegion(regionId, request, session) {
      return (await db.collection('fixture_owner').updateOne({ _id: regionId, fence: request.tick.fence },
        { $inc: { advances: 1 } }, { session })).modifiedCount === 1
    },
    async assignAccess() {
      return { physicalOccupantRunId: null, revision: state.accessRevision ?? 0, hostName: 'Host', shipName: 'Scout' }
    },
    async combat() { return { active: false, lastDamageTick: null } },
    async departure(run, _presence, tick) {
      return state.departureUnknown ? null : { frame: run.frame, tick, proofId: 'departure-support' }
    },
    async arrival(_run, pod) {
      return { frame: pod.frame, proofId: 'pod-interior', ready: !state.blocked, habitable: !state.hazardInside, outsideUnsafe: true }
    },
    async offlineLootAnchor(_run, pod) { return { frame: pod.frame, proofId: 'offline-occupant-support' } },
    async exitHazard() { return true },
    async equipmentGift() { return state.allowGift === true },
    async liveClock(tick) { return { clockId: 'sim-timeline', tick, verifiedCheckpointAgeMs: 0 } },
    async networkLoss() { return true },
    async avatarFrame(run) { return run.frame },
  }
}

module.exports = { transferPorts }

if (require.main === module) {
  process.once('message', async ({ uri, name, request, secret, milliseconds }) => {
    const client = new MongoClient(localAuthMongoUri(uri))
    try {
      if (!/^character_test_[a-f0-9]{32}$/.test(name)) throw Error('Invalid fixture database')
      await requireLocalReplicaPrimary(client)
      const db = client.db(name)
      const service = openStasisTransfer(db, transferPorts(db), Buffer.from(secret, 'hex'), catalog,
        { now: () => new Date(milliseconds) })
      await service.commit(...request)
      // No response is returned to the caller before this process closes.
    } catch (error) {
      console.error(error)
      process.exitCode = 1
    } finally {
      await client.close()
      process.disconnect()
    }
  })
}
