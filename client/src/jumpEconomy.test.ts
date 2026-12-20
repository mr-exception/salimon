import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { assessJumpEconomy } from './jumpEconomy.ts'
import { jumpDistance, LIGHT_SPEED_MPS, LIGHT_YEAR_SECONDS, quoteJump } from './jumpPricing.ts'

const baseline = { massKg: 100_000, percent: 20, impulsePerJoule: 1, speedMps: 0, lightSeconds: 1 }

test('canonical prices scale exactly, and even a near-c quote retains positive cost', () => {
  const charge = quoteJump(baseline).chargeQ
  assert.equal(charge, 5_995_849_160_000n * 60n)
  assert.equal(quoteJump({ ...baseline, speedMps: 100_000_000 }).chargeQ, 3_995_849_160_000n * 60n)
  assert.equal(quoteJump({ ...baseline, massKg: 200_000 }).chargeQ, 2n * charge)
  assert.equal(quoteJump({ ...baseline, percent: 10 }).chargeQ, charge / 2n)
  assert.equal(quoteJump({ ...baseline, lightSeconds: 60 }).chargeQ, 60n * charge)
  assert.equal(quoteJump({ ...baseline, lightSeconds: 0.125 }).chargeQ, charge / 8n)
  assert.equal(quoteJump({ ...baseline, speedMps: LIGHT_SPEED_MPS - 1e-6, lightSeconds: 1e-9 }).chargeQ, 1n)
  for (const input of [{ percent: 0 }, { speedMps: LIGHT_SPEED_MPS }, { speedMps: -1 }, { lightSeconds: 0 },
    { lightSeconds: Infinity }, { massKg: NaN }, { massKg: 0 }, { impulsePerJoule: 0 }, { lightSeconds: Number.MAX_VALUE }]) {
    assert.throws(() => quoteJump({ ...baseline, ...input }), RangeError)
  }
  assert.deepEqual(jumpDistance({ years: 0, months: 12, days: 0, hours: 0, minutes: 0, seconds: 0 }), [31_557_600n, 1n])
})

test('Vesper distances exceed the Scout capacity and finite source budget at baseline', t => {
  const canonical = JSON.parse(readFileSync(new URL('../../core/src/world/publications/starting-world-v1.json', import.meta.url), 'utf8'))
  // Optimistic sample: treat the single authored organic outcrop as entirely eligible browser biomass.
  const outcrop = canonical.resources.outcrops.find((item: { material: string }) => item.material === 'organic-biomass')
  const supply = [{ itemId: 'biomass', accessibleCount: Math.floor(outcrop.initial_mass_kg / 0.5),
    maintenanceCount: 0, gatherTicksPerItem: 30 }]
  const scout = { initialChargeQ: 45_000_000_000n * 60n, capacityQ: 60_000_000_000n * 60n,
    protectedQ: 5_000_000_000n * 60n, generationWatts: 20_000_000, auxiliaryWatts: 110_000, travelTicks: 0n, supply }
  for (const lightSeconds of [canonical.physical.semi_major_axis_meters / LIGHT_SPEED_MPS,
    canonical.distance.system_distance_light_years * LIGHT_YEAR_SECONDS]) {
    const result = assessJumpEconomy({ ...scout, legs: [{ ...baseline, lightSeconds }] })
    assert.equal(result.withinCapacity, false)
    assert.equal(result.withinSupply, false)
    t.diagnostic(`jump J=${result.jumpQ / 60n}; stocked J=${result.availableFuelQ / 60n}; generation floor s=${result.generationTicks / 60n}`)
  }
  const interstellar = assessJumpEconomy({ ...scout,
    legs: [{ ...baseline, lightSeconds: canonical.distance.system_distance_light_years * LIGHT_YEAR_SECONDS }] })
  assert.equal(interstellar.withinYear, false)
})

test('whole repair inputs, finite supply, and auxiliary draw affect budgets independently of generation rate', () => {
  const scenario = { legs: [{ ...baseline, lightSeconds: 0.0000002 }], initialChargeQ: 0n, capacityQ: 90_000_000n,
    protectedQ: 0n, generationWatts: 10_000, auxiliaryWatts: 1_000, travelTicks: 1_000n,
    supply: [{ itemId: 'biomass', accessibleCount: 2, maintenanceCount: 0, gatherTicksPerItem: 30 }] }
  const baselineResult = assessJumpEconomy(scenario)
  const faster = assessJumpEconomy({ ...scenario, generationWatts: 20_000 })
  const repaired = assessJumpEconomy({ ...scenario, supply: [{ ...scenario.supply[0]!, maintenanceCount: 1 }] })
  assert.equal(faster.availableFuelQ, baselineResult.availableFuelQ)
  assert(faster.generationTicks < baselineResult.generationTicks)
  assert.equal(baselineResult.withinSupply, true)
  assert.equal(repaired.withinSupply, false)
  assert.throws(() => assessJumpEconomy({ ...scenario, supply: [{ ...scenario.supply[0]!, accessibleCount: 1.5 }] }))
  assert.throws(() => assessJumpEconomy({ ...scenario, supply: [{ ...scenario.supply[0]!, maintenanceCount: 3 }] }))
})
