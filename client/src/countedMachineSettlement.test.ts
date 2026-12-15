import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settleCountedMachineTick, type CountedMachineSnapshot } from './countedMachineSettlement.ts'
import { freshEquipment } from './equipment.ts'
import { freshBench } from './gearBench.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from './resourceCatalog.ts'
import { resourceLedgerMass } from './resourceLedger.ts'
import { FABRICATOR_RECIPE_ID, freshFabricator } from './scoutFabricator.ts'

const config = { items: WHOLE_ITEM_CATALOG, stores: {}, maxGenerationWatts: 10_000,
  fabricatorPriority: 0, benchPriority: 1, sources: {
    ore: { id: 'ore', resourceId: 'mineral', remainingCount: 4 },
    plant: { id: 'plant', resourceId: 'biomass', remainingCount: 1 },
  } }
const recipeId = 'module:radiation:t2'

function opening(): CountedMachineSnapshot {
  return { shipId: 'ship:scout', tick: 7, power: { version: 1, revision: 3, capacityQ: 20_000,
    freeQ: 5000, safetyQ: 1000, safetyTargetQ: 1000, reservations: [{ consumerId: 'flight', remainingQ: 500 }] },
  ledger: { revision: 5, inventory: { capacityGrams: 10_000, capacitySlots: 12, items: {}, quantities: {}, equipment: freshEquipment() },
    stores: {}, sources: { ore: { ...config.sources.ore, remainingCount: 0 }, plant: { ...config.sources.plant, remainingCount: 0 } },
    coreFuel: [{ itemId: 'mineral', generatedJ60: 29_995_000n }, null, null, null, null], convertedGrams: {},
    fabricator: { ...freshFabricator(), started: 1, job: { id: 1, recipeId: FABRICATOR_RECIPE_ID,
      reservedGrams: 1000, remainingTicks: 1, powerPaused: false } },
    bench: { ...freshBench(), started: 1, job: { id: 1, recipeId, remainingTicks: 1, powerPaused: false } },
  } }
}

const next = (state: CountedMachineSnapshot) => ({ shipId: state.shipId, tick: state.tick + 1,
  expectedRevision: state.ledger.revision, otherRequests: [] })
const grams = (state: CountedMachineSnapshot) => resourceLedgerMass(state.ledger, state.shipId, true, RESOURCE_CATALOG, config.items).shipGrams
const powerQ = (state: CountedMachineSnapshot) => state.power.freeQ + state.power.safetyQ +
  state.power.reservations.reduce((sum, item) => sum + item.remainingQ, 0)

test('settles critical and reserved loads before generation, retires exact fuel mass and advances only funded jobs', () => {
  const before = opening()
  const first = settleCountedMachineTick(before, { ...next(before), otherRequests: [
    { consumerId: 'pod', eligibility: 'life-support', priority: 9, watts: 6000, shortage: 'pause' },
    { consumerId: 'flight', eligibility: 'flight', priority: 2, watts: 500, shortage: 'pause' },
  ] }, config)
  const { snapshot } = first
  assert.equal(first.spentQ, 6500)
  assert.equal(first.generatedQ, 5000)
  assert.equal(powerQ(snapshot), powerQ(before) - first.spentQ + first.generatedQ)
  assert.equal(snapshot.power.safetyQ, 1000)
  assert.equal(snapshot.power.freeQ, 4000)
  assert.equal(snapshot.power.reservations[0]?.remainingQ, 0)
  assert.equal(snapshot.ledger.coreFuel[0], null)
  assert.deepEqual(snapshot.ledger.convertedGrams, { mineral: 1000 })
  assert.equal(grams(snapshot), grams(before) - 1000)
  assert.equal(snapshot.ledger.fabricator.job?.powerPaused, true)
  assert.equal(snapshot.ledger.bench.job?.powerPaused, true)

  const second = settleCountedMachineTick(snapshot, next(snapshot), config)
  assert.equal(second.spentQ, 2000)
  assert.equal(second.generatedQ, 0)
  assert.equal(second.snapshot.ledger.bench.tray?.recipeId, recipeId)
  assert.equal(second.snapshot.ledger.fabricator.job?.remainingTicks, 1)
  assert.equal(grams(second.snapshot), grams(snapshot) - 1500)
})

test('discarded candidate leaves custody unchanged and stale tick or revision cannot settle twice', () => {
  const initial = opening()
  const before = { ...initial, power: { ...initial.power, freeQ: 8000, capacityQ: 9501 } }
  const previous = structuredClone(before)
  const input = next(before)
  const candidate = settleCountedMachineTick(before, input, config)
  assert.equal(candidate.snapshot.ledger.fabricator.tray?.jobId, 1)
  assert.equal(candidate.snapshot.ledger.bench.tray?.jobId, 1)
  assert.deepEqual(before, previous) // Dropping a proposal models a caller that does not publish it.
  assert.deepEqual(settleCountedMachineTick(before, input, config), candidate)
  assert.throws(() => settleCountedMachineTick(candidate.snapshot, input, config), /Stale/)
  assert.throws(() => settleCountedMachineTick(candidate.snapshot, { ...next(candidate.snapshot), expectedRevision: input.expectedRevision }, config), /Stale/)
  const later = settleCountedMachineTick(candidate.snapshot, next(candidate.snapshot), config)
  assert.equal(later.spentQ, 0)
  assert.deepEqual(later.snapshot.ledger.bench.tray, candidate.snapshot.ledger.bench.tray)
  assert.deepEqual(later.snapshot.ledger.fabricator.tray, candidate.snapshot.ledger.fabricator.tray)
})

test('at full reserve a partial fuel unit stays locked and keeps its full mass', () => {
  const initial = opening()
  const before = { ...initial, power: { ...initial.power, capacityQ: powerQ(initial) } }
  // Leave neither ordinary job enough free power for a full paid tick.
  const blocked = { ...before, power: { ...before.power, freeQ: 0, reservations: [{ consumerId: 'flight', remainingQ: 5500 }] } }
  const tick = settleCountedMachineTick(blocked, next(blocked), config)
  assert.equal(tick.generatedQ, 0)
  assert.equal(tick.spentQ, 0)
  assert.deepEqual(tick.snapshot.ledger.coreFuel, blocked.ledger.coreFuel)
  assert.equal(grams(tick.snapshot), grams(blocked))
  const partial = settleCountedMachineTick(blocked, { ...next(blocked), otherRequests: [
    { consumerId: 'pod', eligibility: 'life-support', priority: 0, watts: 1, shortage: 'pause' },
  ] }, config)
  assert.equal(partial.generatedQ, 1)
  assert.equal(partial.snapshot.ledger.coreFuel[0]?.generatedJ60, 29_995_001n)
  assert.equal(powerQ(partial.snapshot), powerQ(blocked))
  assert.equal(grams(partial.snapshot), grams(blocked))
})
