import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { MARKER_KIT_ID } from '../../../client/src/scoutFabricator.ts'
import { localClient } from '../flight-program/offline-fixture.mts'
import { claim, open, seed, start } from './command-fixture.mts'

async function fixture(t: TestContext) {
  const client = localClient()
  const name = `salimon_ship_boundary_${randomUUID().replaceAll('-', '')}`
  const db = client.db(name)
  t.after(async () => { try { await db.dropDatabase() } finally { await client.close() } })
  assert.ok((await db.command({ hello: 1 })).isWritablePrimary)
  await seed(db, 'home')
  return { db, name }
}

test('fenced ship commands authorize before admission and publish custody, sequence and receipt once', async t => {
  const { db } = await fixture(t)
  await seed(db, 'other')
  const time = { ms: 0 }
  const owner = open(db, 'home', time)
  const neighbor = open(db, 'other', time)
  const tick = await owner.clock.recover()
  const foreign = await neighbor.clock.recover()
  assert.equal(tick.kind, 'active')
  assert.equal(foreign.kind, 'active')
  assert.equal(tick.fence, foreign.fence)
  const first = owner.boundary(), duplicate = owner.boundary()
  await assert.rejects(first.admit('guest-session', claim, tick), /not authorized/)
  await assert.rejects(neighbor.boundary('home').admit('owner-session', claim, foreign), /Unverified/)
  assert.deepEqual(await Promise.all([
    first.admit('owner-session', claim, tick), duplicate.admit('owner-session', claim, tick),
  ]), ['queued', 'queued'])
  const [committed, replay] = await Promise.all([first.commitNext(tick), duplicate.commitNext(tick)])
  assert.ok(committed)
  assert.deepEqual(replay, committed)
  assert.deepEqual(await first.admit('owner-session', claim, tick), committed)
  assert.equal(committed.sequence, 1)
  assert.equal(committed.revision, 1)
  const ships = db.collection<{ _id: string; state: { inventory: { items: object }; stores: object };
    revision: number; watermark: number }>('ship_custody')
  const operations = db.collection('ship_operation_receipts')
  const sequences = db.collection<{ _id: string; sequence: number }>('ship_operation_sequences')
  const home = JSON.stringify(['home', 'ship:scout'])
  const before = await ships.findOne({ _id: home })
  assert.ok(before)
  assert.equal(before.revision, 1)
  assert.equal(before.watermark, 1)
  assert.deepEqual(before.state.inventory.items, { [MARKER_KIT_ID]: 1 })
  await assert.rejects(first.admit('owner-session', { ...claim, intent: { ...claim.intent, jobId: 2 } }, tick), /conflicts/)
  await assert.rejects(first.admit('owner-session', { ...claim, operationId: 'stale' }, tick), /Stale ship revision/)
  await assert.rejects(neighbor.boundary('home').admit('owner-session', claim, foreign), /Unverified/)
  assert.equal(await operations.countDocuments(), 1)

  // Force a receipt write failure after the transaction has tentatively changed custody and sequence.
  await db.command({ collMod: 'ship_operation_receipts', validator: { 'command.operationId': { $ne: 'rollback' } } })
  const rollback = { ...start, operationId: 'rollback' }
  assert.equal(await first.admit('owner-session', rollback, tick), 'queued')
  await assert.rejects(first.commitNext(tick), { code: 121 })
  assert.deepEqual(await ships.findOne({ _id: home }), before)
  assert.equal((await sequences.findOne({ _id: 'home' }))?.sequence, 1)
  assert.equal(await operations.countDocuments(), 1)

  // Change server-owned admission after enqueue and verify the execution check.
  assert.equal(await first.admit('owner-session', start, tick), 'queued')
  const craftingGrants = [{ actorId: 'owner', containerIds: ['cabinet'] }]
  await ships.updateOne({ _id: home }, { $set: { craftingGrants: [{ actorId: 'owner', containerIds: ['cross-ship'] }] } })
  await assert.rejects(first.commitNext(tick), /not authorized/)
  await ships.updateOne({ _id: home }, { $set: { craftingGrants } })
  assert.deepEqual(await ships.findOne({ _id: home }), before)

  assert.equal(await first.admit('owner-session', start, tick), 'queued')
  time.ms = 2100
  const successor = open(db, 'home', time)
  const recovered = await successor.clock.recover()
  assert.equal(recovered.kind, 'active')
  await assert.rejects(first.commitNext(tick), /Unverified/)
  await assert.rejects(first.admit('owner-session', claim, tick), /Unverified/)
  assert.deepEqual(await ships.findOne({ _id: home }), before)
  assert.equal(await operations.countDocuments(), 1)

  const live = successor.boundary()
  assert.deepEqual(await live.admit('owner-session', claim, recovered), committed)
  assert.equal(await live.admit('owner-session', start, recovered), 'queued')
  const reserved = await live.commitNext(recovered)
  assert.equal(reserved?.sequence, 2)
  const after = await ships.findOne({ _id: home })
  assert.ok(after)
  assert.equal(after.watermark, 2)
  assert.deepEqual((after.state.stores as Record<string, { items: object }>).cabinet?.items, { mineral: 1 })
  assert.deepEqual((after.state.stores as Record<string, { items: object }>).locked?.items, { mineral: 2 })
  assert.equal(await operations.countDocuments(), 2)
  assert.equal((await sequences.findOne({ _id: 'other' }))?.sequence, 0)
})

test('a new process owner reconciles the committed result after a lost reply', { timeout: 15_000 }, async t => {
  const { db, name } = await fixture(t)
  const child = fork(fileURLToPath(new URL('./command-crash.mts', import.meta.url)), [name], { execArgv: ['--experimental-strip-types'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  assert.deepEqual(await once(child, 'exit'), [71, null])
  const owner = open(db, 'home', { ms: 120_000 })
  const tick = await owner.clock.recover()
  assert.equal(tick.kind, 'active')
  assert.equal(tick.tick, '0')
  const boundary = owner.boundary()
  const receipt = await boundary.admit('owner-session', claim, tick)
  assert.notEqual(receipt, 'queued')
  assert.deepEqual(receipt, await db.collection('ship_operation_receipts').findOne({}))
  assert.equal(await boundary.commitNext(tick), undefined)
  const stored = await db.collection('ship_custody').findOne({})
  assert.equal(stored?.revision, 1)
  assert.equal(stored?.watermark, 1)
  assert.deepEqual(stored?.state.inventory.items, { [MARKER_KIT_ID]: 1 })
  assert.equal(await db.collection('ship_operation_receipts').countDocuments(), 1)
})
