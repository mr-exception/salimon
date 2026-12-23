import assert from 'node:assert/strict'
import test from 'node:test'
import { candidate, roundTrip } from './simulation.mts'
import { crossing, forecastJ, isSafe, podSurvivesTenDays, refuel, robustTrip, siteFuelJ } from './study.mts'
import { cohortWorlds, openStarterWorld } from './worlds.mts'

test('the candidate Scout flies safely on the live, lightest and heaviest worlds', async () => {
  for (const world of [await openStarterWorld(), cohortWorlds[0]!, cohortWorlds.at(-1)!]) {
    const found = robustTrip(world, candidate)
    assert(found, world.id)
    for (const { trip } of found.disturbed) assert(trip.thrustJ <= found.trip.thrustJ * (1 + candidate.quoteMargin))
    assert(found.trip.landingJ * 2 < candidate.emergencyReserveJ)
    assert(found.trip.peakW * 2 < candidate.reverseW)
    // The 60 Hz flight must agree with the coarser study step.
    const fine = roundTrip(world, candidate, { ascentS: found.ascentS, stepS: 1 / 60 })
    assert(isSafe(fine, candidate))
    assert(Math.abs(fine.thrustJ / found.trip.thrustJ - 1) < 0.002)
  }
})

test('losing thrust during takeoff stops spending and lets the ship fall', async () => {
  const cut = roundTrip(await openStarterWorld(), candidate, { ascentS: 600, cutAtPoweredS: 60 })
  assert(cut.cut && cut.contact && !isSafe(cut, candidate))
  assert(cut.touchdownMps > 20)
})

test('fuel, tank and pod figures support the candidate', () => {
  assert.equal(siteFuelJ(candidate), candidate.capacityJ)
  assert.deepEqual(refuel(candidate, 'biomass'), { seconds: 3000, items: 60, unattendedS: 250 })
  assert(podSurvivesTenDays(candidate))
  assert(crossing(candidate, 3.0e11, forecastJ(candidate) - 1e9)!.days < 21)
  assert.equal(crossing({ ...candidate, shipSystemsW: 110_000 }, 3.0e11, candidate.capacityJ), undefined)
})
