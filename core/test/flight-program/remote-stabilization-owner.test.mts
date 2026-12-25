import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import type { ClientSession } from 'mongodb'
import type { StabilizationAuthority } from '../../src/stabilization/owner.ts'
import { body, deploy, input, moduleState, stop } from './stabilization-fixture.mts'
import { localClient } from './offline-fixture.mts'

const require = createRequire(import.meta.url)
const { openRemoteStabilization } =
  require('../../dist/stabilization/owner.js') as typeof import('../../src/stabilization/owner.ts')

test('compiled stabilization settles the mounted unit, originating ledger and actual target once across retries', async t => {
  const client = localClient()
  const db = client.db('stabilization_test_' + randomUUID().replaceAll('-', ''))
  t.after(async () => { try { await db.dropDatabase() } finally { await client.close() } })
  const origin = db.collection<{ _id: string; module: ReturnType<typeof moduleState>; power: ReturnType<typeof input>['power'] }>('fixture_origin')
  const target = db.collection<{ _id: string; body: ReturnType<typeof body> }>('fixture_target')
  const owners = db.collection<{ _id: string; fence: number; revision: number }>('fixture_region')
  await origin.insertOne({ _id: 'scout', module: moduleState(), power: input('1').power })
  await target.insertOne({ _id: 'target', body: body([0, 0.6, 0]) })
  await owners.insertOne({ _id: 'region', fence: 1, revision: 1 })
  // In MongoDB a transaction that starts while another one creates a collection can see the other writes of that one, but
  // not the new collection. A second attempt then missed the first receipt. Only the very first receipt can meet this.
  await db.createCollection('remote_stabilization_ticks')
  let fail = false
  let canRead = true
  const authority: StabilizationAuthority = {
    async lock(command, session: ClientSession) {
      return (await owners.updateOne({ _id: command.regionId, fence: command.tick.fence },
        { $inc: { revision: 1 } }, { session })).matchedCount === 1
    },
    async read(command, session) {
      assert.equal(canRead, true, 'retry must use the committed receipt instead of requesting power again')
      const ship = (await origin.findOne({ _id: 'scout' }, { session }))!
      const wreck = (await target.findOne({ _id: 'target' }, { session }))!
      return { ...input(command.tick.tick, ship.module, wreck.body), power: ship.power }
    },
    async write(_command, result, session) {
      await origin.updateOne({ _id: 'scout' }, { $set: { module: result.module, power: result.power.state } }, { session })
      await target.updateOne({ _id: 'target' }, { $set: { body: result.target! } }, { session })
      if (fail) throw Error('fixture write failure')
    },
  }
  const first = openRemoteStabilization(db, authority)
  const second = openRemoteStabilization(db, authority)
  const deployment = { regionId: 'region', moduleId: 'remote-module', operationId: 'deploy-operation', tick: { fence: 1, tick: '1' }, intent: deploy }
  const deployed = await Promise.all([first.settle(deployment), second.settle(deployment)])
  assert.deepEqual(deployed[0], deployed[1])
  assert.equal(deployed[0]?.deployedQ, 20)
  const pre = (await origin.findOne({ _id: 'scout' }))!
  const preTarget = (await target.findOne({ _id: 'target' }))!
  assert.equal(pre.power.freeQ, input('1').power.freeQ - 20)
  const brake = { ...deployment, tick: { fence: 1, tick: '2' }, operationId: 'brake-operation', intent: stop }
  fail = true
  await assert.rejects(first.settle(brake), /write failure/)
  assert.deepEqual(await origin.findOne({ _id: 'scout' }), pre)
  assert.deepEqual(await target.findOne({ _id: 'target' }), preTarget)
  fail = false
  const result = await second.settle(brake)
  assert.equal(result.firedQ, 60)
  const after = (await origin.findOne({ _id: 'scout' }))!
  assert.equal(after.power.freeQ, pre.power.freeQ - 60)
  assert.equal(after.module.units[0]?.durability, '49980/1')
  assert.ok((await target.findOne({ _id: 'target' }))!.body.omega[1] < preTarget.body.omega[1])

  await owners.updateOne({ _id: 'region' }, { $set: { fence: 2 } })
  canRead = false
  await assert.rejects(first.settle(brake), /Stale stabilization owner/)
  const successor = openRemoteStabilization(db, authority)
  assert.deepEqual(await successor.settle({ ...brake, tick: { fence: 2, tick: '2' } }), result)
  await assert.rejects(successor.settle({ ...brake, operationId: 'different-operation', tick: { fence: 2, tick: '2' } }), /already settled/)
  assert.deepEqual(await origin.findOne({ _id: 'scout' }), after)
  assert.equal(await db.collection('remote_stabilization_ticks').countDocuments(), 2)
})
