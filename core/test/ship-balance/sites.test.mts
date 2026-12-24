import assert from 'node:assert/strict'
import test from 'node:test'
import { SCOUT_FLIGHT } from '../../src/flight/scout-flight.ts'
import { crossingDays, detailShares, directions, flyTo, fromZone, hullReachM, landsFromSlowerOrbit, outing, pad, parkedDays, scannerWatts, siteProposal,
  temperatureC, temperatureHpPerS } from './sites.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const { terrain } = await openStarterSource(), starter = await openStarterWorld()
const world = { ...starter, muM3PerS2: starter.mu }
const { landing, scanner } = siteProposal

test('the pad holds the hull at any heading, and only the ring around the starting zone is too steep', () => {
  assert(hullReachM < landing.padRadiusM && 2 * landing.padRadiusM < landing.shipSpacingM)
  const spread = directions(2000).filter(direction => Math.acos(direction[1]) * terrain.radiusM > landing.starterZoneRadiusM)
  assert(spread.length > 1990)
  assert(spread.every(direction => { const { fits, slopeDeg } = pad(terrain, direction); return fits && slopeDeg < 0.6 }))
  for (const bearing of [0, 1, 2, 3, 4, 5, 6]) {
    assert(pad(terrain, fromZone(terrain, 60, bearing)).fits)
    assert(pad(terrain, fromZone(terrain, 330, bearing)).slopeDeg > landing.walkMaxSlopeDeg)
    assert(pad(terrain, fromZone(terrain, landing.starterZoneRadiusM, bearing)).fits)
  }
})

test('a Scout reaches the ground anywhere, also a quarter turn from its orbit and with thrust ten percent off', () => {
  const pole = flyTo(world, terrain, [0, 0, 1])
  assert(Math.abs(pole.planeDeg - 90) < 0.1)
  for (const trip of [pole, flyTo(world, terrain, [0.3, -0.5, 0.4]), flyTo(world, terrain, [0, 0, 1], 0.9), flyTo(world, terrain, [0, 0, 1], 1.1)]) {
    assert.equal(trip.kind, 'landed')
    assert(trip.missM < 0.5 && trip.touchdownMps < 1.5 && trip.clearanceM > 1000)
    assert(trip.thrustJ < pole.thrustJ * SCOUT_FLIGHT.budget && trip.thrustJ < 1.6e9)
  }
  // The build of #1280 must trim the orbit first or make the landing program more tolerant.
  assert(landsFromSlowerOrbit(world, terrain, 0) && !landsFromSlowerOrbit(world, terrain, 1))
})

test('the starting suit and one radiation module last long enough outside, and the poles need tier 3', () => {
  const spread = directions(5000).map(direction => temperatureHpPerS(temperatureC(direction)))
  const share = (protection: number) => spread.filter(rate => rate <= protection).length / spread.length
  assert(share(2) > 0.44 && share(5) > 0.7 && share(10) === 1)
  assert.equal(temperatureC([0, 1, 0]), 24)
  const cold = { temperatureC: 4, radiation: siteProposal.climate.radiationHpPerS, poison: siteProposal.climate.toxicityHpPerS }
  const bare = outing(cold, ['module:temperature:t1']), fitted = outing(cold, ['module:temperature:t1', 'module:radiation:t1'])
  assert(Math.abs(bare.hurtS! - 100) < 0.1 && Math.abs(bare.deadS! - 300) < 0.1)
  assert(Math.abs(fitted.brokenS! - 500) < 0.1 && Math.abs(fitted.deadS! - 600) < 0.1)
})

test('the scanner shows the starting system, and its draw leaves both long trips and long absences possible', () => {
  // The next planet is 3.0e11 to 4.3e11 m away.
  assert(scanner.rangeM > 4.3e11 && scanner.rangeM * scanner.shipShare < 3.0e11)
  assert(detailShares(terrain.radiusM).lap > 0.3 && detailShares(terrain.radiusM).ground < 0.05)
  assert.equal(scannerWatts, 500)
  assert(crossingDays(scannerWatts, 4.27e11)! < 40)
  assert.equal(crossingDays(3_000, 4.27e11), undefined)
  assert(parkedDays(45e9) > 60)
})
