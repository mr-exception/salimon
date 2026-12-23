import { forecastPodSurvival, startPodPower, TEN_DAY_TICKS } from '../../src/characters/pod-power.ts'
import { WHOLE_ITEM_CATALOG } from '../../src/crafting/catalog.ts'
import { emptyCoreFuelQueue, generateCoreFuel, loadCoreFuel } from '../../src/power/coreFuelQueue.ts'
import { advanceSurvival, freshSurvival, survivalPolicy } from '../../src/survival/survival.ts'
import { roundTrip, type Candidate, type Flight } from './simulation.mts'
import type { World } from './worlds.mts'

type Trip = ReturnType<typeof roundTrip>

export function isSafe(trip: Trip, ship: Candidate) {
  return trip.contact && !trip.cut && !trip.short && trip.touchdownMps <= ship.safeTouchdownMps && trip.siteErrorM < 2 &&
    trip.orbit.lowestM > ship.orbitAltitudeM * 0.95 && trip.orbit.highestM < ship.orbitAltitudeM * 1.05
}

const durations = [300, 400, 500, 600, 700, 800, 900]

/** Try the flight durations a program could offer and keep the cheapest that lands safely. */
export function cheapestTrip(world: World, ship: Candidate, flight: Omit<Flight, 'ascentS'> = {},
  options: readonly number[] = durations) {
  let best: { readonly ascentS: number; readonly trip: Trip } | undefined
  for (const ascentS of options) {
    const trip = roundTrip(world, ship, { ...flight, ascentS })
    if (isSafe(trip, ship) && (!best || trip.thrustJ < best.trip.thrustJ)) best = { ascentS, trip }
  }
  return best
}

/** Real mass and delivered thrust differ from the forecast by up to five percent each. */
export function disturbedTrips(world: World, ship: Candidate, ascentS: number) {
  return [0.95, 1, 1.05].flatMap(massScale => [0.95, 1, 1.05].map(thrustScale =>
    ({ massScale, thrustScale, trip: roundTrip(world, ship, { ascentS, massScale, thrustScale }) })))
}

/** The cheapest duration that still lands safely in all nine disturbed flights. Small margins fail this first. */
export function robustTrip(world: World, ship: Candidate) {
  const options = durations.map(ascentS => ({ ascentS, trip: roundTrip(world, ship, { ascentS }) }))
    .filter(({ trip }) => isSafe(trip, ship)).sort((a, b) => a.trip.thrustJ - b.trip.thrustJ)
  for (const option of options) {
    const disturbed = disturbedTrips(world, ship, option.ascentS)
    if (disturbed.every(({ trip }) => isSafe(trip, ship))) return { ...option, disturbed }
  }
  return undefined
}

/** Empty tank to full, always keeping the five Core positions stocked with one item. */
export function refuel(ship: Candidate, itemId: 'mineral' | 'biomass') {
  const catalog = { get: (id: string) => ({ unique: false, unitGrams: WHOLE_ITEM_CATALOG[id]!.gramsPerItem,
    yieldJoules: ship.fuelJ[id as 'mineral' | 'biomass'] }) }
  const capacityQ = BigInt(ship.capacityJ) * 60n
  // The queue function moves at most `maxWatts` quanta a call, so one call settles one second at 60 ticks.
  let queue = emptyCoreFuelQueue(), storedQ = 0n, seconds = 0, items = 0
  while (storedQ < capacityQ) {
    queue.forEach((slot, index) => { if (!slot) { queue = loadCoreFuel(catalog, queue, index, itemId); items++ } })
    const step = generateCoreFuel(catalog, queue, ship.generationW * 60, capacityQ - storedQ)
    queue = step.queue
    storedQ += step.generatedJ60
    seconds++
  }
  return { seconds, items: items - queue.filter(Boolean).length, unattendedS: 5 * ship.fuelJ[itemId] / ship.generationW }
}

/** Fuel at one published starting site: 60 kg of mineral and 15 kg of biomass. */
export const siteFuelJ = (ship: Candidate) => 60 * ship.fuelJ.mineral + 30 * ship.fuelJ.biomass

export function podSurvivesTenDays(ship: Candidate) {
  const capacityQ = ship.capacityJ * 60
  const pod = startPodPower('starter', { watts: 2, wearPerTick: 1, maximumDurability: 51_840_001, priority: 1 })
  return forecastPodSurvival({ version: 1, revision: 0, capacityQ, freeQ: capacityQ, safetyTargetQ: 0, safetyQ: 0, reservations: [] },
    [{ pod, occupant: { runId: 'study', presence: 'offline' } }], 'starter', [{ ticks: TEN_DAY_TICKS, other: [] }], 0)
    .survivedTicks === TEN_DAY_TICKS
}

/** Fastest straight crossing between planets on `energyJ`: speed up, coast, stop. Ignores the star's pull. */
export function crossing(ship: Candidate, distanceM: number, energyJ: number) {
  // energy = 2 m v + systems * distance / v; take the faster root.
  const a = 2 * ship.dryMassKg, c = ship.shipSystemsW * distanceM, root = energyJ ** 2 - 4 * a * c
  if (root < 0) return undefined
  const cruiseMps = (energyJ + Math.sqrt(root)) / (2 * a)
  return { cruiseMps, days: (distanceM / cruiseMps + ship.dryMassKg * cruiseMps / 2 * (1 / ship.aheadW + 1 / ship.reverseW)) / 86_400 }
}

/** What one full tank can commit to a forecast after the emergency reserve and the launch margin. */
export const forecastJ = (ship: Candidate) => (ship.capacityJ - ship.emergencyReserveJ) / (1 + ship.quoteMargin)

export function awakeFor(seconds: number) {
  const state = advanceSurvival(freshSurvival(), Math.round(seconds * 60))
  return { health: state.health, hungerPercent: state.hunger / 38_880, movement: survivalPolicy(state).movement }
}
