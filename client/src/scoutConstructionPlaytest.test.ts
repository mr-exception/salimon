import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ResourceSession } from './resourceSession.ts'
import { createTopDownState, PLAYER_ID, stepTopDown, type TopDownState } from './topDownRuntime.ts'
import { point2 } from './topDownFrames.ts'
import { CORE_INITIAL_RESERVE_J } from './scoutEnergyCore.ts'
import { LOCKER_BUILD, LOCKER_CARGO_ID, LOCKER_MOUNT_ID } from './scoutConstructionPlaytest.ts'

const mineral = 'source:landing:mineral:01', biomass = 'source:landing:biology:01'
function move(world: TopDownState, x: number, y: number): TopDownState {
  return { ...world, entities: world.entities.map(entity => entity.id === PLAYER_ID
    ? { ...entity, anchor: { frame: 'ship:scout', point: point2(x, y) } } : entity) }
}
function fixture(x: number, y: number) {
  let bytes: string | null = null
  let failing = false
  const storage = {
    getItem: () => bytes,
    setItem: (_key: string, value: string) => { if (failing) throw Error('quota'); bytes = value },
  }
  const world = move(createTopDownState('exterior', true), x, y)
  const open = () => new ResourceSession(storage, world, undefined, undefined, () => 0)
  const live = new ResourceSession(storage, world, undefined, undefined, () => 0,
    { expectedSave: null, wholeCargo: true, lockerPlaytest: true })
  const seed = (id: typeof mineral | typeof biomass, grams: number) => live.transfer({
    revision: live.snapshot.revision, from: { kind: 'source', id }, to: { kind: 'player' },
    resourceId: id === mineral ? 'mineral' : 'biomass', grams,
  })
  return { live, open, seed, storage, quota: (fail: boolean) => { failing = fail } }
}
function ticks(session: ResourceSession, count: number) {
  for (let i = 0; i < count; ++i) session.advance(stepTopDown(session.world, [0, 0]))
}

test('locker plan requires reach, retains contribution mass, pauses final placement while occupied and reloads as usable storage', () => {
  const { live, open, seed, storage, quota } = fixture(-1.25, -1.5)
  assert.equal(live.error, '')
  assert.equal(live.lockerState, 'mount')
  assert.equal(live.contributeConstruction(LOCKER_MOUNT_ID, 'mineral', 1, live.snapshot.revision), false)
  live.world = move(live.world, 0, 4)
  assert.equal(live.changeLockerPlan(true, live.snapshot.revision), false)
  live.world = move(live.world, -1.25, -1.5)
  assert.ok(live.changeLockerPlan(true, live.snapshot.revision), live.feedback)
  assert.equal(live.contributeConstruction(LOCKER_MOUNT_ID, 'mineral', 1, live.snapshot.revision), false)
  assert.ok(seed(mineral, 3000))
  assert.ok(seed(biomass, 500))
  const mass = live.payload().shipGrams
  assert.ok(live.contributeConstruction(LOCKER_MOUNT_ID, 'mineral', 1, live.snapshot.revision))
  assert.equal(live.payload().shipGrams, mass)
  assert.ok(live.changeLockerPlan(false, live.snapshot.revision))
  assert.equal(live.snapshot.inventory.items.mineral, 3)
  assert.equal(live.payload().shipGrams, mass)
  assert.ok(live.changeLockerPlan(true, live.snapshot.revision))
  assert.ok(live.contributeConstruction(LOCKER_MOUNT_ID, 'mineral', 2, live.snapshot.revision))
  assert.ok(live.contributeConstruction(LOCKER_MOUNT_ID, 'biomass', 1, live.snapshot.revision))
  assert.equal(live.lockerState, 'assembling')
  ticks(live, 120)
  assert.equal(open().snapshot.lockerBuild?.completedTicks, 120)
  ticks(live, LOCKER_BUILD.ticks - 121)
  assert.equal(live.snapshot.lockerBuild?.completedTicks, LOCKER_BUILD.ticks - 1)
  live.world = move(live.world, -2.18, -1.51)
  ticks(live, 1)
  assert.equal(live.lockerState, 'assembling')
  live.world = move(live.world, -1.25, -1.5)
  const before = storage.getItem()
  quota(true)
  ticks(live, 1)
  assert.equal(storage.getItem(), before)
  assert.equal(live.lockerState, 'assembling')
  quota(false)
  const restored = open()
  assert.equal(restored.error, '')
  ticks(restored, 1)
  assert.equal(restored.lockerState, 'installed')
  assert.equal(restored.payload().shipGrams, mass)
  assert.ok(restored.world.entities.some(entity => entity.id === LOCKER_CARGO_ID && !entity.nonSolid))
  assert.ok(restored.transfer({ from: { kind: 'player' }, to: { kind: 'store', id: LOCKER_CARGO_ID }, grams: 1000, resourceId: 'mineral', revision: restored.snapshot.revision }))
  assert.equal(open().snapshot.stores[LOCKER_CARGO_ID]?.items?.mineral, 1)
  assert.equal(open().payload().shipGrams, mass)
  assert.equal(restored.withdraw('mineral', 1000, restored.snapshot.revision), false)
})

test('fresh configured repair pauses without power and resumes the same exact suit job after reload', () => {
  const { live, open, seed, storage } = fixture(.8, 1.1)
  assert.ok(seed(mineral, 2000))
  const fresh = JSON.parse(storage.getItem()!)
  const suit = fresh.inventory.equipment.instances[0]
  suit.location = { kind: 'inventory' }
  suit.remaining = '1999/2'
  fresh.core.reserveJ60 = 0
  fresh.core.spentJ60 = CORE_INITIAL_RESERVE_J * 60
  fresh.fabricator.otherSpentJ60 = fresh.core.spentJ60
  storage.setItem('', JSON.stringify(fresh))
  const repair = open()
  assert.equal(repair.error, '')
  assert.ok(repair.startSuitRepair(suit.id, '1/2', repair.snapshot.revision), repair.feedback)
  const units = repair.snapshot.bench.job!.remainingTicks
  ticks(repair, 3)
  assert.equal(repair.snapshot.bench.job!.powerPaused, true)
  assert.equal(repair.snapshot.bench.job!.remainingTicks, units)
  const restored = open()
  assert.equal(restored.snapshot.bench.job!.repair?.suitId, suit.id)
  assert.ok(restored.depositCoreFuel('mineral', 1000, restored.snapshot.revision))
  ticks(restored, 12)
  assert.equal(restored.snapshot.core.spentJ60 - fresh.core.spentJ60, 3000)
  assert.ok(restored.claimBench(restored.snapshot.bench.tray!.jobId, restored.snapshot.revision))
  assert.deepEqual(restored.snapshot.inventory.equipment!.instances[0], { ...suit, remaining: '1000/1' })
  assert.equal(restored.snapshot.bench.repairs![0]!.claimed, true)
  assert.equal(live.snapshot.sources[mineral]!.remainingCount, 58)
})
