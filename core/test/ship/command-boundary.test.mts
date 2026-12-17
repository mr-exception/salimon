import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { claimFabricatorOutput, FABRICATOR_GRAMS, FABRICATOR_TICKS, MARKER_KIT_ID } from '../../../client/src/scoutFabricator.ts'
import { reserveCraftingIngredients } from '../../../client/src/craftingSources.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../client/src/resourceCatalog.ts'
import { resourceInventoryUsage, startingResourceInventory, type ResourceInventory } from '../../../client/src/resourceInventory.ts'
import type { ResourceLedger } from '../../../client/src/resourceLedger.ts'
import { localClient } from '../flight-program/offline-fixture.mts'
import { claim, open, seed, start } from './command-fixture.mts'

const require = createRequire(import.meta.url)
const { ShipCommandBoundary } =
  require('../../dist/ship/command-boundary.js') as typeof import('../../src/ship/command-boundary.ts')

async function fixture(t: TestContext, monitorCommands = false) {
  const client = localClient(monitorCommands)
  const name = `salimon_ship_boundary_${randomUUID().replaceAll('-', '')}`
  const db = client.db(name)
  t.after(async () => { try { await db.dropDatabase() } finally { await client.close() } })
  assert.ok((await db.command({ hello: 1 })).isWritablePrimary)
  await seed(db, 'home')
  return { db, name, client }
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

test('character inventories are isolated and commit or roll back with ship custody', async t => {
  const { db, client } = await fixture(t, true)
  const regionId = 'home', shipId = 'ship:scout'
  const home = JSON.stringify([regionId, shipId])
  type Ledger = ResourceLedger & Required<Pick<ResourceLedger, 'fabricator'>>
  const ships = db.collection<{ _id: string; state: Ledger }>('ship_custody')
  const characters = db.collection<{ _id: string; actorId: string; status: string;
    carried: { regionId: string; shipId: string; revision: number; inventory: ResourceInventory } }>('characters')
  const operations = db.collection('ship_operation_receipts')
  const sequences = db.collection('ship_operation_sequences')
  const inventory = startingResourceInventory()
  await characters.insertMany([
    { _id: 'alice', actorId: 'owner', status: 'alive', carried: { regionId, shipId, revision: 0, inventory } },
    { _id: 'bob', actorId: 'passenger', status: 'alive', carried: { regionId, shipId, revision: 0,
      inventory: { ...inventory, items: { mineral: 2 } } } },
  ])
  await ships.updateOne({ _id: home }, { $push: { craftingGrants: { actorId: 'passenger', containerIds: [] } } })
  const { clock } = open(db, regionId, { ms: 0 })
  const tick = await clock.recover()
  assert.equal(tick.kind, 'active')
  type Tick = typeof tick
  let reachable = false
  let bobCharacterId = 'bob', bobActorId = 'passenger', bobShipId = shipId
  let validations = 0
  const custodyReads: string[] = []
  client.on('commandStarted', event => {
    if (event.databaseName !== db.databaseName || event.commandName !== 'find') return
    const collection = event.command.find
    if (collection === 'characters' || collection === 'ship_operation_receipts') custodyReads.push(collection)
  })
  async function deniedBeforeCustody(run: () => Promise<unknown>, reason: RegExp) {
    const readsBefore = custodyReads.length, validationsBefore = validations
    await assert.rejects(run, reason)
    assert.deepEqual(custodyReads.slice(readsBefore), [])
    assert.equal(validations, validationsBefore)
  }
  const boundary = new ShipCommandBoundary<Ledger, Tick, ResourceInventory>(db, regionId, {
    resolveSession: async id => ({ actorId: id === 'a' ? 'owner' : bobActorId,
      shipId: id === 'a' ? shipId : bobShipId, regionId: id === 'foreign' ? 'other' : regionId,
      characterId: id === 'unbound' ? undefined : id === 'a' ? 'alice' : bobCharacterId }),
    checkTick: (scope, supplied, session, mode) => mode === 'write'
      ? clock.guardFixtureWrite(scope, supplied, session) : clock.verifyFixtureRead(scope, supplied, session),
    characterCustody: {
      authorizeInteraction: async () => reachable,
      validateInventory: carried => {
        validations++
        resourceInventoryUsage(carried, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
      },
      transition: (state, carried, intent, access) => {
        if (intent.kind === 'claim') {
          const claimed = claimFabricatorOutput(state.fabricator, carried, intent.jobId, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
          return { state: { ...state, fabricator: claimed.fabricator }, inventory: claimed.inventory }
        }
        assert.equal(intent.recipeId, MARKER_KIT_ID)
        const reserved = reserveCraftingIngredients({ ...state, inventory: carried }, state.revision, {},
          { shipId: access.shipId, authorizedContainerIds: new Set(access.authorizedContainerIds) },
          { mineral: 1 }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
        const id = state.fabricator.started + 1
        return { inventory: reserved.inventory, state: { ...state, stores: reserved.stores,
          fabricator: { ...state.fabricator, started: id, job: { id, recipeId: MARKER_KIT_ID,
            remainingTicks: FABRICATOR_TICKS, reservedGrams: FABRICATOR_GRAMS, powerPaused: false } } } }
      },
    },
  })
  const stored = (id: string) => characters.findOne({ _id: id })
  await deniedBeforeCustody(() => boundary.admit('a', claim, tick), /interaction not authorized/)
  reachable = true
  await assert.rejects(boundary.admit('unbound', claim, tick), /Character command not authorized/)
  await assert.rejects(boundary.admit('foreign', claim, tick), /Character command not authorized/)
  const bobBefore = await stored('bob')
  custodyReads.length = 0
  assert.equal(await boundary.admit('a', claim, tick), 'queued')
  assert.deepEqual(custodyReads, ['characters', 'ship_operation_receipts'])
  assert.equal(validations, 1)
  const receipt = await boundary.commitNext(tick)
  assert.equal(receipt?.characterId, 'alice')
  assert.deepEqual(await boundary.admit('a', claim, tick), receipt)
  await assert.rejects(boundary.admit('b', claim, tick), /conflicts/)
  assert.deepEqual(await stored('bob'), bobBefore)
  const aliceAfter = await stored('alice')
  assert.equal(aliceAfter?.carried.revision, 1)
  assert.deepEqual(aliceAfter?.carried.inventory.items, { [MARKER_KIT_ID]: 1 })
  assert.deepEqual((await ships.findOne({ _id: home }))?.state.inventory, inventory)

  assert.equal(await boundary.admit('b', start, tick), 'queued')
  bobCharacterId = 'alice'
  bobActorId = 'owner'
  await deniedBeforeCustody(() => boundary.commitNext(tick), /binding changed/)
  bobCharacterId = 'bob'
  bobActorId = 'passenger'
  assert.equal(await boundary.admit('b', start, tick), 'queued')
  bobCharacterId = 'alice'
  await deniedBeforeCustody(() => boundary.commitNext(tick), /binding changed/)
  bobCharacterId = 'bob'
  assert.equal(await boundary.admit('b', start, tick), 'queued')
  bobShipId = 'ship:foreign'
  await deniedBeforeCustody(() => boundary.commitNext(tick), /binding changed/)
  bobShipId = shipId
  assert.equal(await boundary.admit('b', start, tick), 'queued')
  await ships.updateOne({ _id: home }, { $pull: { craftingGrants: { actorId: 'passenger' } } })
  await deniedBeforeCustody(() => boundary.commitNext(tick), /Ship command not authorized/)
  await deniedBeforeCustody(() => boundary.admit('b', start, tick), /Ship command not authorized/)
  await ships.updateOne({ _id: home }, { $push: { craftingGrants: { actorId: 'passenger', containerIds: [] } } })
  assert.equal(await boundary.admit('b', start, tick), 'queued')
  reachable = false
  await deniedBeforeCustody(() => boundary.commitNext(tick), /interaction not authorized/)
  reachable = true
  assert.equal(await boundary.admit('b', start, tick), 'queued')
  await characters.updateOne({ _id: 'bob' }, { $inc: { 'carried.revision': 1 } })
  await assert.rejects(boundary.commitNext(tick), /Stale character inventory revision/)

  const before = { bob: await stored('bob'), ship: await ships.findOne({ _id: home }), sequence: await sequences.findOne({}) }
  const rollback = { ...start, operationId: 'rollback-character' }
  // Reject publication after the transaction has tentatively changed both custody records.
  await db.command({ collMod: 'ship_operation_receipts', validator: { 'command.operationId': { $ne: rollback.operationId } } })
  assert.equal(await boundary.admit('b', rollback, tick), 'queued')
  await assert.rejects(boundary.commitNext(tick), { code: 121 })
  assert.deepEqual(await stored('bob'), before.bob)
  assert.deepEqual(await ships.findOne({ _id: home }), before.ship)
  assert.deepEqual(await sequences.findOne({}), before.sequence)
  assert.equal(await operations.countDocuments(), 1)

  assert.equal(await boundary.admit('b', start, tick), 'queued')
  assert.equal((await boundary.commitNext(tick))?.characterId, 'bob')
  assert.equal((await stored('bob'))?.carried.revision, 2)
  assert.deepEqual((await stored('bob'))?.carried.inventory.items, { mineral: 1 })
  assert.deepEqual(await stored('alice'), aliceAfter)
  assert.deepEqual((await ships.findOne({ _id: home }))?.state.inventory, inventory)
})
