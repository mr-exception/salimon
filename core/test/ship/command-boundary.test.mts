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
import type { PowerRequest } from '../../src/power/powerLedger.ts'
import { LOCKER_MOUNT_ID, PLAYTEST_CONSTRUCTION_STORES } from '../../../client/src/scoutConstructionPlaytest.ts'
import { localClient } from '../flight-program/offline-fixture.mts'
import { claim, open, openFundedFabricator, seed, start } from './command-fixture.mts'

const require = createRequire(import.meta.url)
const { ShipCommandBoundary } =
  require('../../dist/ship/command-boundary.js') as typeof import('../../src/ship/command-boundary.ts')
const { openFabricatorBoundary } =
  require('../../dist/ship/fabricator-boundary.js') as typeof import('../../src/ship/fabricator-boundary.ts')
const { freshFabricator, stepFabricator, FABRICATOR_WATTS } =
  require('../../dist/crafting/scoutFabricator.js') as typeof import('../../src/crafting/scoutFabricator.ts')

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
        assert.equal(intent.machine, 'fabricator')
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

test('compiled counted Fabricator debits and claims across two characters without copying carried stock onto the ship', async t => {
  const { db } = await fixture(t)
  const regionId = 'home', shipId = 'ship:scout'
  const home = JSON.stringify([regionId, shipId])
  type State = import('../../src/ship/fabricator-boundary.ts').FabricatorCustody
  const ships = db.collection<{ _id: string; revision: number; watermark: number; state: State }>('ship_custody')
  const characters = db.collection<{ _id: string; actorId: string; status: string;
    carried: { regionId: string; shipId: string; revision: number; inventory: ResourceInventory } }>('characters')
  const receipts = db.collection('ship_operation_receipts')
  const counters = db.collection('ship_operation_sequences')
  const definition = { shipId, capacityGrams: 50_000, capacitySlots: 12 }
  const definitions = { cabinet: definition, locked: definition, [LOCKER_MOUNT_ID]: PLAYTEST_CONSTRUCTION_STORES[LOCKER_MOUNT_ID] }
  const stores = Object.fromEntries(Object.entries(definitions).map(([id, meta]) =>
    [id, { id, shipId: meta.shipId, capacityGrams: meta.capacityGrams, capacitySlots: meta.capacitySlots,
      quantities: {}, items: { mineral: 1 } }]))
  await ships.updateOne({ _id: home }, { $set: { state: { shipId, stores, fabricator: freshFabricator() },
    craftingGrants: [{ actorId: 'alice', containerIds: ['cabinet'] },
      { actorId: 'bob', containerIds: ['cabinet', LOCKER_MOUNT_ID] }] },
    $push: { containers: { id: LOCKER_MOUNT_ID, shipId } } })
  await characters.insertMany(['alice', 'bob'].map(id => {
    const items: ResourceInventory['items'] = id === 'alice' ? { mineral: 1 } : {}
    return { _id: id, actorId: id, status: 'alive',
      carried: { regionId, shipId, revision: 0, inventory: { ...startingResourceInventory(), items } } }
  }))
  const { clock } = open(db, regionId, { ms: 0 })
  const tick = await clock.recover()
  assert.equal(tick.kind, 'active')
  let reachable = false
  const boundary = openFabricatorBoundary<typeof tick>(db, regionId, shipId, definitions, {
    resolveSession: async id => ['alice', 'bob'].includes(id) ? { characterId: id, actorId: id, shipId, regionId } : null,
    authorizeInteraction: async () => reachable, // Disposable owner supplies reach.
    checkTick: (scope, supplied, session, mode) => mode === 'write'
      ? clock.guardFixtureWrite(scope, supplied, session) : clock.verifyFixtureRead(scope, supplied, session),
  })
  const ship = () => ships.findOne({ _id: home })
  const stock = async (id: string) => (await characters.findOne({ _id: id }))!.carried.inventory.items
  const operation = (revision: number, operationId: string) => ({ ...start, expectedRevision: revision, operationId })
  const tray = (revision: number, jobId: number) => ({ ...claim, expectedRevision: revision, operationId: 'claim-' + jobId,
    intent: { ...claim.intent, jobId } })
  async function completeWithPaidTicks() {
    // Command execution never supplies power. Model a separately funded completion using the compiled tick transition.
    const opening = (await ship())!
    assert.equal(opening.state.fabricator.job?.remainingTicks, FABRICATOR_TICKS)
    let candidate = opening.state.fabricator
    assert.equal(stepFabricator(candidate, 0).job?.remainingTicks, FABRICATOR_TICKS)
    assert.equal(candidate.tray, null)
    for (let i = 0; i < FABRICATOR_TICKS; i++) candidate = stepFabricator(candidate, FABRICATOR_WATTS)
    await ships.updateOne({ _id: home, revision: opening.revision },
      { $set: { 'state.fabricator': candidate }, $inc: { revision: 1 } })
  }

  await assert.rejects(boundary.admit('alice', operation(0, 'alice-start'), tick), /interaction not authorized/)
  reachable = true
  await assert.rejects(boundary.admit('alice', { ...start, intent: { ...start.intent, machine: 'bench' } }, tick), /interaction not authorized/)
  assert.equal(await boundary.admit('alice', operation(0, 'alice-start'), tick), 'queued')
  assert.equal((await boundary.commitNext(tick))?.characterId, 'alice')
  assert.deepEqual(await stock('alice'), {})
  assert.deepEqual((await ship())?.state.stores.cabinet?.items, { mineral: 1 })
  assert.equal((await ship())?.state.fabricator.job?.reservedGrams, FABRICATOR_GRAMS)
  await completeWithPaidTicks()
  assert.equal(await boundary.admit('alice', tray(2, 1), tick), 'queued')
  const awarded = await boundary.commitNext(tick)
  assert.deepEqual(await boundary.admit('alice', tray(2, 1), tick), awarded)
  await assert.rejects(boundary.admit('bob', tray(2, 1), tick), /conflicts/)
  await assert.rejects(boundary.admit('alice', { ...tray(2, 2), operationId: 'claim-1' }, tick), /conflicts/)
  assert.deepEqual(await stock('alice'), { [MARKER_KIT_ID]: 1 })
  assert.deepEqual(await stock('bob'), {})

  await db.command({ collMod: 'ship_operation_receipts', validator: { 'command.operationId': { $ne: 'bob-rollback' } } })
  const snapshot = async () => ({ ship: await ship(), characters: await characters.find({}).sort({ _id: 1 }).toArray(),
    sequence: await counters.findOne({}), receipts: await receipts.countDocuments() })
  const before = await snapshot()
  assert.equal(await boundary.admit('bob', operation(3, 'bob-rollback'), tick), 'queued')
  await assert.rejects(boundary.commitNext(tick), { code: 121 })
  assert.deepEqual(await snapshot(), before)
  assert.equal(await boundary.admit('bob', operation(3, 'bob-start'), tick), 'queued')
  await boundary.commitNext(tick)
  assert.deepEqual((await ship())?.state.stores.cabinet?.items, {})
  assert.deepEqual((await ship())?.state.stores.locked?.items, { mineral: 1 })
  assert.deepEqual((await ship())?.state.stores[LOCKER_MOUNT_ID], stores[LOCKER_MOUNT_ID])
  await completeWithPaidTicks()
  assert.equal(await boundary.admit('bob', tray(5, 2), tick), 'queued')
  assert.equal((await boundary.commitNext(tick))?.characterId, 'bob')
  assert.deepEqual(await stock('alice'), { [MARKER_KIT_ID]: 1 })
  assert.deepEqual(await stock('bob'), { [MARKER_KIT_ID]: 1 })
  assert.equal((await ship())?.state.fabricator.claimed, 2)
  assert.equal((await ship())?.state.fabricator.tray, null)
  assert.equal(Object.hasOwn((await ship())!.state, 'inventory'), false)
  const empty = await snapshot()
  // The granted placeholder still has a mineral, but Bob has exhausted eligible stock.
  assert.equal(await boundary.admit('bob', operation(6, 'shortage'), tick), 'queued')
  await assert.rejects(boundary.commitNext(tick), /Insufficient crafting stock/)
  assert.deepEqual(await snapshot(), empty)
})

test('fenced Fabricator settles paid live work across process loss without a connected player', { timeout: 120_000 }, async t => {
  const { db, name } = await fixture(t)
  const shipId = 'ship:scout', regionId = 'home'
  const home = JSON.stringify([regionId, shipId])
  type State = import('../../src/ship/fabricator-boundary.ts').FabricatorCustody
  const ships = db.collection<{ _id: string; revision: number; watermark: number; state: State }>('ship_custody')
  const initial = (await ships.findOne({ _id: home }))!
  const initialQ = FABRICATOR_WATTS * FABRICATOR_TICKS
  await ships.updateOne({ _id: home }, { $set: { state: { shipId, fabricator: freshFabricator(),
    stores: { cabinet: initial.state.stores.cabinet! },
    funding: { clock: null, power: { version: 1, revision: 0, freeQ: initialQ,
      capacityQ: initialQ + 4000, safetyTargetQ: 1000, safetyQ: 1000,
      reservations: [{ consumerId: 'flight', remainingQ: 3000 }] } } } } })
  const characters = db.collection<{ _id: string; actorId: string; status: string;
    carried: { regionId: string; shipId: string; revision: number; inventory: ResourceInventory } }>('characters')
  await characters.insertOne({ _id: 'pilot', actorId: 'owner', status: 'alive',
    carried: { regionId, shipId, revision: 0, inventory: { ...startingResourceInventory(), items: { mineral: 1 } } } })
  const child = fork(fileURLToPath(new URL('./command-crash.mts', import.meta.url)), [name, 'funded-fabricator'],
    { execArgv: ['--experimental-strip-types'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  const exited = once(child, 'exit')
  const first = await Promise.race([once(child, 'message'), exited])
  assert.deepEqual(first, ['funded', undefined])
  child.kill('SIGKILL')
  assert.deepEqual(await exited, [null, 'SIGKILL'])

  const ship = async () => (await ships.findOne({ _id: home }))!
  const stopped = await ship()
  assert.equal(stopped.state.fabricator.job?.remainingTicks, FABRICATOR_TICKS - 1)
  assert.equal(stopped.state.funding?.power.freeQ, initialQ - FABRICATOR_WATTS)
  assert.equal(stopped.state.funding?.clock?.tick, '1')
  const time = { ms: 120_000, connected: false, otherRequests: [] as PowerRequest[] }
  const { clock, commands, settlement } = openFundedFabricator(db, time)
  const recovered = await clock.recover()
  assert.equal(recovered.kind, 'active')
  assert.equal(recovered.tick, '0')
  await assert.rejects(settlement.settle(recovered, stopped.revision), /anchor required/)
  await settlement.resume(recovered)
  await settlement.resume(recovered)
  const anchored = await ship()
  assert.equal(anchored.revision, stopped.revision + 1)
  assert.deepEqual(anchored.state.fabricator, stopped.state.fabricator)
  assert.deepEqual(anchored.state.funding?.power, stopped.state.funding?.power)
  await assert.rejects(settlement.settle(recovered, anchored.revision), /nonconsecutive/)

  time.ms += 17
  const next = await clock.pulse()
  assert.equal(next.kind, 'active')
  await assert.rejects(settlement.resume(next), /recovery anchor/)
  const custody = async () => ({ ship: await ship(), sequence: await db.collection('ship_operation_sequences').findOne({}),
    owner: await db.collection('qualification_heads').findOne({}), receipts: await db.collection('ship_operation_receipts').find({}).toArray() })
  const firstCritical = { consumerId: 'control-a', eligibility: 'critical', priority: 0, watts: 5000, shortage: 'pause' } as const
  const secondCritical = { ...firstCritical, consumerId: 'control-b' }
  const beforeUnsupported = await custody()
  for (const request of [firstCritical, secondCritical]) {
    time.otherRequests = [request]
    await assert.rejects(settlement.settle(next, anchored.revision), /does not support other power requests/)
    assert.deepEqual(await custody(), beforeUnsupported)
  }
  time.otherRequests = []
  const beforeFailure = await db.collection('ship_operation_sequences').findOne({})
  await db.command({ collMod: 'ship_custody', validator: { 'state.funding.clock.last.tick': { $ne: '1' } } })
  await assert.rejects(settlement.settle(next, anchored.revision), { code: 121 })
  assert.deepEqual(await ship(), anchored)
  assert.deepEqual(await db.collection('ship_operation_sequences').findOne({}), beforeFailure)
  await db.command({ collMod: 'ship_custody', validator: {} })
  const receipt = await settlement.settle(next, anchored.revision)
  assert.equal(receipt.fundedQ, FABRICATOR_WATTS)
  assert.equal(receipt.spentQ, FABRICATOR_WATTS)
  const beforeRejectedReplay = await custody()
  time.otherRequests = [firstCritical, secondCritical]
  await assert.rejects(settlement.settle(next, anchored.revision), /does not support other power requests/)
  assert.deepEqual(await custody(), beforeRejectedReplay)
  time.otherRequests = []
  assert.deepEqual(await settlement.settle(next, anchored.revision), receipt)
  await assert.rejects(settlement.settle(next, receipt.revision), /Conflicting/)
  assert.equal((await ship()).revision, receipt.revision)
  assert.equal((await ship()).state.fabricator.job?.remainingTicks, FABRICATOR_TICKS - 2)

  let current = next
  let revision = receipt.revision
  for (let index = 2; index < FABRICATOR_TICKS; index++) {
    time.ms = 120_000 + Math.ceil(index * 1000 / 60)
    const sample = await clock.pulse()
    assert.equal(sample.kind, 'active')
    current = sample
    revision = (await settlement.settle(sample, revision)).revision
  }
  await assert.rejects(settlement.settle(next, revision), /Unverified live/)
  const completed = await ship()
  assert.equal(completed.state.fabricator.tray?.jobId, 1)
  assert.equal(completed.state.funding?.power.freeQ, 0)
  assert.equal(completed.state.funding?.power.revision, FABRICATOR_TICKS)
  assert.equal(completed.state.funding?.power.safetyQ, 1000)
  assert.deepEqual(completed.state.funding?.power.reservations, [{ consumerId: 'flight', remainingQ: 3000 }])
  const take = { ...claim, expectedRevision: revision }
  await assert.rejects(commands.admit('owner-session', take, current), /not authorized/)
  time.connected = true
  assert.equal(await commands.admit('owner-session', take, current), 'queued')
  const claimed = await commands.commitNext(current)
  assert.equal(claimed?.characterId, 'pilot')
  assert.deepEqual(await commands.admit('owner-session', take, current), claimed)
  assert.deepEqual((await characters.findOne({ _id: 'pilot' }))?.carried.inventory.items, { [MARKER_KIT_ID]: 1 })
  assert.equal(await commands.admit('owner-session', { ...start, operationId: 'second-job', expectedRevision: claimed!.revision }, current), 'queued')
  const second = (await commands.commitNext(current))!
  time.connected = false
  time.ms = 120_000 + Math.ceil(FABRICATOR_TICKS * 1000 / 60)
  const paused = await clock.pulse()
  assert.equal(paused.kind, 'active')
  assert.equal((await settlement.settle(paused, second.revision)).fundedQ, 0)
  assert.deepEqual((await ship()).state.fabricator.job, { id: 2, recipeId: MARKER_KIT_ID,
    reservedGrams: FABRICATOR_GRAMS, remainingTicks: FABRICATOR_TICKS, powerPaused: true })
  assert.deepEqual((await characters.findOne({ _id: 'pilot' }))?.carried.inventory.items, { [MARKER_KIT_ID]: 1 })
  const beforeGap = await ship()
  time.ms += 34
  const gap = await clock.pulse()
  assert.equal(gap.kind, 'active')
  await assert.rejects(settlement.settle(gap, beforeGap.revision), /nonconsecutive/)
  assert.deepEqual(await ship(), beforeGap)
})

test('counted fuel and protected recharge settle once with the ship tick', async t => {
  const { db } = await fixture(t)
  const shipId = 'ship:scout'
  const home = JSON.stringify(['home', shipId])
  type State = import('../../src/ship/fabricator-boundary.ts').FabricatorCustody
  const ships = db.collection<{ _id: string; revision: number; state: State }>('ship_custody')
  const initial = (await ships.findOne({ _id: home }))!
  const fuel = {
    catalogVersion: 'scout-fuel:r1-playtest-v1', maxWatts: 10_000, converted: {},
    queue: [{ itemId: 'mineral', generatedJ60: '29999950' }, { itemId: 'mineral', generatedJ60: '0' },
      { itemId: 'biomass', generatedJ60: '0' }, null, null],
  } as const
  await ships.updateOne({ _id: home }, { $set: { state: { ...initial.state, shipId, fabricator: freshFabricator(),
    funding: { clock: null, fuel, power: { version: 1, revision: 0, freeQ: 6750, capacityQ: 10_000,
      safetyTargetQ: 100, safetyQ: 50, reservations: [{ consumerId: 'flight', remainingQ: 3000 }] } } } } })
  const read = async () => (await ships.findOne({ _id: home }))!
  const time = { ms: 0, connected: false }
  const { clock, settlement } = openFundedFabricator(db, time)
  const anchor = await clock.recover()
  assert.equal(anchor.kind, 'active')
  await settlement.resume(anchor)
  const opening = await read()
  time.ms = 17
  const next = await clock.pulse()
  assert.equal(next.kind, 'active')
  await db.command({ collMod: 'ship_custody', validator: { 'state.funding.clock.last.generatedQ': { $ne: 200 } } })
  await assert.rejects(settlement.settle(next, opening.revision), { code: 121 })
  assert.deepEqual(await read(), opening)
  await db.command({ collMod: 'ship_custody', validator: {} })
  const receipt = await settlement.settle(next, opening.revision)
  assert.equal(receipt.generatedQ, 200)
  assert.equal(receipt.retiredFuelGrams, 1000)
  const converted = await read()
  assert.deepEqual(await settlement.settle(next, opening.revision), receipt)
  assert.deepEqual(await read(), converted)
  assert.deepEqual(converted.state.funding?.fuel?.queue, [null, fuel.queue[1], { itemId: 'biomass', generatedJ60: '150' }, null, null])
  assert.deepEqual(converted.state.funding?.fuel?.converted, { mineral: 1 })
  assert.deepEqual(converted.state.funding?.power, { ...opening.state.funding!.power, revision: 1, safetyQ: 100, freeQ: 6900 })

  const restartedTime = { ms: 120_000, connected: false }
  const restarted = openFundedFabricator(db, restartedTime)
  const recovered = await restarted.clock.recover()
  assert.equal(recovered.kind, 'active')
  await restarted.settlement.resume(recovered)
  const resumed = await read()
  assert.deepEqual(resumed.state.funding?.fuel, converted.state.funding?.fuel)
  assert.deepEqual(resumed.state.funding?.power, converted.state.funding?.power)
  restartedTime.ms += 17
  const full = await restarted.clock.pulse()
  assert.equal(full.kind, 'active')
  assert.equal((await restarted.settlement.settle(full, resumed.revision)).generatedQ, 0)
  assert.deepEqual((await read()).state.funding?.fuel, converted.state.funding?.fuel)
})

test('Core transfer binds reach, ship revision, carried inventory and slot receipt in one commit', async t => {
  const { db } = await fixture(t)
  const shipId = 'ship:scout', regionId = 'home'
  const home = JSON.stringify([regionId, shipId])
  type State = import('../../src/ship/fabricator-boundary.ts').FabricatorCustody
  const ships = db.collection<{ _id: string; revision: number; state: State }>('ship_custody')
  const initial = (await ships.findOne({ _id: home }))!
  await ships.updateOne({ _id: home }, { $set: { state: { ...initial.state, shipId, fabricator: freshFabricator(), funding: {
    clock: null, power: { version: 1, revision: 0, freeQ: 0, capacityQ: 10_000, safetyTargetQ: 0, safetyQ: 0, reservations: [] },
    fuel: { catalogVersion: 'scout-fuel:r1-playtest-v1', maxWatts: 10_000, converted: {},
      queue: [{ itemId: 'mineral', generatedJ60: '1' }, null, null, null, null] },
  } } } })
  const characters = db.collection<{ _id: string; actorId: string; status: string;
    carried: { regionId: string; shipId: string; revision: number; inventory: ResourceInventory } }>('characters')
  await characters.insertOne({ _id: 'pilot', actorId: 'owner', status: 'alive',
    carried: { regionId, shipId, revision: 0, inventory: { ...startingResourceInventory(), items: { biomass: 1 } } } })
  const time = { ms: 0, connected: true, coreReach: false }
  const { clock, commands, settlement } = openFundedFabricator(db, time)
  const tick = await clock.recover()
  assert.equal(tick.kind, 'active')
  await settlement.resume(tick)
  const snapshot = async () => ({ ship: (await ships.findOne({ _id: home }))!, pilot: (await characters.findOne({ _id: 'pilot' }))! })
  const opening = await snapshot()
  const load = { expectedRevision: opening.ship.revision, operationId: 'fuel-load',
    intent: { kind: 'load', machine: 'core', slot: 1, itemId: 'biomass' } } as const
  await assert.rejects(commands.admit('owner-session', load, tick), /not authorized/)
  time.coreReach = true
  assert.equal(await commands.admit('owner-session', load, tick), 'queued')
  time.coreReach = false
  await assert.rejects(commands.commitNext(tick), /not authorized/)
  assert.deepEqual(await snapshot(), opening)
  time.coreReach = true
  assert.equal(await commands.admit('owner-session', load, tick), 'queued')
  await db.createCollection('ship_operation_receipts', { validator: { 'command.operationId': { $ne: 'fuel-load' } } })
  await assert.rejects(commands.commitNext(tick), { code: 121 })
  assert.deepEqual(await snapshot(), opening)
  await db.command({ collMod: 'ship_operation_receipts', validator: {} })
  assert.equal(await commands.admit('owner-session', load, tick), 'queued')
  const loaded = (await commands.commitNext(tick))!
  assert.deepEqual(await commands.admit('owner-session', load, tick), loaded)
  await assert.rejects(commands.admit('owner-session', { ...load, intent: { ...load.intent, slot: 2 } }, tick), /conflicts/)
  const holding = await snapshot()
  assert.deepEqual(holding.pilot.carried.inventory.items, {})
  assert.deepEqual(holding.ship.state.funding?.fuel?.queue[1], { itemId: 'biomass', generatedJ60: '0' })
  const take = { expectedRevision: loaded.revision, operationId: 'fuel-take', intent: { kind: 'take', machine: 'core', slot: 0 } } as const
  assert.equal(await commands.admit('owner-session', take, tick), 'queued')
  await assert.rejects(commands.commitNext(tick), /Only waiting Core fuel/)
  assert.deepEqual(await snapshot(), holding)
  assert.equal(await commands.admit('owner-session', { ...take, intent: { ...take.intent, slot: 1 } }, tick), 'queued')
  await commands.commitNext(tick)
  const restored = await snapshot()
  assert.deepEqual(restored.pilot.carried.inventory.items, opening.pilot.carried.inventory.items)
  assert.deepEqual(restored.ship.state.funding?.fuel, opening.ship.state.funding?.fuel)
})
