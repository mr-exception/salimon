import { SCOUT_FLIGHT, stepFlight, type FlightWorld, type ShipFlight } from '../../src/flight/scout-flight.ts'
import { GEAR_DEFINITIONS } from '../../src/crafting/equipment.ts'
import { length, sub, type Vec3 } from '../../src/world/vector.ts'
import { ORBITAL_WRECK, orbitalWreck } from '../../src/wrecks/orbital-wreck.ts'
import { meetAndDock, inOrbitFrom } from './meeting.mts'
import type { Terrain } from './sites.mts'
import { runStabilizers } from './stabilizers.mts'
import type { stationOf } from './station.mts'

const degrees = (rad: number) => rad * 180 / Math.PI
/** The contents weigh far less than the hull, but they count. */
export const wreckKg = SCOUT_FLIGHT.dryMassKg + GEAR_DEFINITIONS[ORBITAL_WRECK.modules[0]]!.grams / 1000 + ORBITAL_WRECK.items.mineral + ORBITAL_WRECK.items.biomass

/** The wreck of one period, as it appears. */
export function appearing(period: number, world: FlightWorld, station: ReturnType<typeof stationOf>, radiusM: number, epochS = period * ORBITAL_WRECK.periodTicks / 60) {
  const { positionM, velocityMps, plan, ...hull } = orbitalWreck(period, station.poseAt(epochS), radiusM, world.muM3PerS2)
  return { ...hull, plan, motion: { epochS, positionM, velocityMps, massKg: wreckKg, frameId: world.frameId } } as ShipFlight & { readonly aft: Vec3; readonly spin: Vec3 }
}

/** Let it drift alone, and see how its height changes and how close it comes to the station. */
export function drift(world: FlightWorld, station: ReturnType<typeof stationOf>, start: ShipFlight, days: number) {
  let flight = start, lowestM = Infinity, highestM = 0, closestM = Infinity
  for (let second = 0; second < days * 86_400; second++) {
    const next = stepFlight(flight, world, 60, () => false)
    if (next.kind !== 'flying') throw Error('The wreck fell down')
    flight = next.flight
    const { positionM, epochS } = flight.motion, heightM = length(positionM) - flight.plan.siteM
    lowestM = Math.min(lowestM, heightM); highestM = Math.max(highestM, heightM)
    closestM = Math.min(closestM, length(sub(positionM, station.poseAt(epochS).positionM)))
  }
  return { lowestM, highestM, closestM, flight }
}

/** Take off from the starting site, meet the wreck, stop its turn and dock. */
export function salvage(world: FlightWorld, terrain: Terrain, station: ReturnType<typeof stationOf>, period: number, delivered: number) {
  const wreck = appearing(period, world, station, terrain.radiusM), turnDegPerS = degrees(length(wreck.spin))
  const { program, ...me } = inOrbitFrom(world, terrain, [0, 1, 0], SCOUT_FLIGHT.dryMassKg, period * 137 % 5000)
  const { spin, ...steady } = wreck
  return { turnDegPerS, ...meetAndDock(world, me, steady, delivered),
    stopped: runStabilizers({ program: 'stop', degreesPerS: turnDegPerS, axis: spin, massKg: wreckKg, delivered }) }
}
