import { GEAR_DEFINITIONS } from '../../src/crafting/equipment.ts'
import * as q from '../../src/crafting/exact.ts'
import { readyForTakeoff, SCOUT_FLIGHT, SCOUT_TURN_RAD_PER_S, STARTER_ARC_S, stepFlight,
  type FlightWorld, type ShipFlight } from '../../src/flight/scout-flight.ts'
import { freshHazards, hazardRates, stepHazards, type HazardType } from '../../src/survival/hazards.ts'
import { advanceSurvival, freshSurvival, METER } from '../../src/survival/survival.ts'
import { add, cross, dot, length, normal, rotateVector, scale, sub, type Vec3 } from '../../src/world/vector.ts'
import { candidate, type Candidate } from './simulation.mts'
import { crossing, forecastJ } from './study.mts'
import type { openStarterSource } from './worlds.mts'

/** Values for #1280 that the owner approved on 2026-12-24. No game code reads them yet. */
export const siteProposal = {
  landing: {
    /** The hull with its margin and the apron behind the door fit this circle at any heading. */
    padRadiusM: 9, hull: { halfWidthM: 4.2, halfLengthM: 7.5 }, apron: { halfWidthM: 1.5, aftM: 8.5 },
    maxSlopeDeg: 8, maxBumpM: 0.5, shipSpacingM: 32, starterZoneRadiusM: 600, walkMaxSlopeDeg: 32,
  },
  climate: { warmestC: 24, coldestC: -76, radiationHpPerS: 1, toxicityHpPerS: 0 },
  scanner: { rangeM: 5e11, shipShare: 0.4, detailM: 1e6, pulseS: 5, keepS: 3 * 3600, watts: 300, pulseJ: 1_000 },
} as const
const { landing, climate, scanner } = siteProposal

export type Terrain = Awaited<ReturnType<typeof openStarterSource>>['terrain']
const degrees = 180 / Math.PI

/** Evenly spread directions, the same on every run. */
export function directions(count: number): Vec3[] {
  const golden = Math.PI * (3 - Math.sqrt(5))
  return Array.from({ length: count }, (_, i) => {
    const z = 1 - (2 * i + 1) / count, r = Math.sqrt(1 - z * z)
    return [r * Math.cos(golden * i), r * Math.sin(golden * i), z]
  })
}
/** A direction this many metres of ground away from the starting zone's centre. */
export function fromZone(terrain: Terrain, metres: number, bearing: number): Vec3 {
  const angle = metres / terrain.radiusM
  return [Math.sin(angle) * Math.cos(bearing), Math.cos(angle), Math.sin(angle) * Math.sin(bearing)]
}

/** The ground under a landing pad: the tilt of its best-fitting plane, and the largest bump or dip from that plane. */
export function pad(terrain: Terrain, direction: Vec3, radiusM: number = landing.padRadiusM, gridM = 1.5) {
  const up = normal(direction), east = normal(cross(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up)), north = cross(up, east)
  const points: [number, number, number][] = [], n = Math.floor(radiusM / gridM)
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const x = i * gridM, y = j * gridM
    if (Math.hypot(x, y) <= radiusM) points.push([x, y, terrain.elevationM(add(scale(up, terrain.radiusM), add(scale(east, x), scale(north, y))))])
  }
  // The grid is symmetric, so each axis fits on its own.
  const mean = points.reduce((sum, [, , h]) => sum + h, 0) / points.length
  const square = points.reduce((sum, [x]) => sum + x * x, 0)
  const a = points.reduce((sum, [x, , h]) => sum + x * h, 0) / square, b = points.reduce((sum, [, y, h]) => sum + y * h, 0) / square
  const bumpM = Math.max(...points.map(([x, y, h]) => Math.abs(h - mean - a * x - b * y)))
  const slopeDeg = Math.atan(Math.hypot(a, b)) * degrees
  return { slopeDeg, bumpM, fits: slopeDeg <= landing.maxSlopeDeg && bumpM <= landing.maxBumpM }
}

/** Farthest hull or apron corner from the ship's centre. */
export const hullReachM = Math.max(Math.hypot(landing.hull.halfWidthM, landing.hull.halfLengthM),
  Math.hypot(landing.apron.halfWidthM, landing.apron.aftM))

type Fly = { readonly flight: ShipFlight; readonly spentJ: number; readonly seconds: number }
const stepTicks = 15

/** Take off from the starting zone, turn the orbit over the target and land there. `delivered` scales the real thrust. */
export function flyTo(world: FlightWorld, terrain: Terrain, direction: Vec3, delivered = 1) {
  const kernel: FlightWorld['kernel'] = { gravity: world.kernel.gravity,
    step: (state, seconds, thrust) => world.kernel.step(state, seconds,
      thrust && { ...thrust, powerW: thrust.powerW * delivered, fundedJ: thrust.powerW * delivered * seconds }) }
  const on: FlightWorld = { ...world, kernel }
  const up = normal(direction), site = scale(up, terrain.radiusM + terrain.elevationM(up))
  const takeoff = run(on, readyForTakeoff(terrain.surfacePointM([0, 0]), on, SCOUT_FLIGHT.dryMassKg, 0))
  if (!takeoff.flight.orbiting) throw Error('Takeoff missed its orbit')

  // Swing the orbit's plane at the point a quarter orbit from the target, where the smallest turn reaches it.
  let { motion, heading } = takeoff.flight, spentJ = 0, seconds = 0
  const plane = normal(cross(motion.positionM, motion.velocityMps))
  const wanted = normal(sub(plane, scale(up, dot(plane, up)))), turnRad = Math.acos(Math.min(1, dot(plane, wanted)))
  const speed = length(motion.velocityMps)
  const accelerationMps2 = SCOUT_FLIGHT.aheadW * delivered / motion.massKg
  const changeMps = 2 * speed * Math.sin(turnRad / 2)
  const step = (seconds: number, thrust?: Parameters<typeof kernel.step>[2]) => {
    const next = kernel.step(motion, seconds, thrust)
    if (next.kind !== 'advanced') throw Error('Orbit change left the ordinary flight envelope')
    motion = next.state
  }
  if (changeMps > 1) {
    const node = normal(cross(plane, wanted))
    const toNode = () => {
      const at = normal(motion.positionM)
      const angle = Math.atan2(dot(cross(at, node), plane), dot(at, node))
      // Either crossing of the two planes serves. Leave time to turn the hull.
      const half = Math.PI, rate = speed / length(motion.positionM)
      return ((angle % half) + half) % half / rate - changeMps / accelerationMps2 / 2
    }
    const goal = () => sub(scale(normal(cross(wanted, motion.positionM)), Math.sqrt(world.muM3PerS2 / length(motion.positionM))), motion.velocityMps)
    const turn = (to: Vec3, elapsed: number) => {
      const angle = Math.atan2(length(cross(heading, to)), dot(heading, to))
      if (angle > 1e-9) heading = normal(rotateVector(heading, normal(cross(heading, to)), Math.min(angle, SCOUT_TURN_RAD_PER_S * elapsed)))
    }
    for (let left = toNode(); left < 40 || left > 1; left = toNode()) {
      if (left <= 1 && seconds > 40) break
      turn(normal(goal()), 1)
      step(1)
      seconds++
    }
    for (let i = 0; i < 4 * 120; i++) {
      // Stop when the rest is small or lies behind the hull. Chasing it would turn the ship back and forth.
      const missing = goal(), missingMps = length(missing)
      if (missingMps < 0.02 || missingMps < 20 && dot(heading, missing) < 0.5 * missingMps) break
      turn(normal(missing), stepTicks / 60)
      // Close half of a small rest at a time, so that strong engines do not overshoot.
      const watts = Math.min(SCOUT_FLIGHT.aheadW, missingMps / 2 / (stepTicks / 60) * motion.massKg) * Math.max(0, dot(heading, normal(missing)))
      step(stepTicks / 60, { direction: heading, powerW: watts, fundedJ: watts * stepTicks / 60 })
      spentJ += watts * stepTicks / 60
      seconds += stepTicks / 60
    }
  }
  const landingStart: ShipFlight = { motion, heading, orbiting: true, program: { kind: 'landing' },
    plan: { up, along: normal(cross(wanted, up)), siteM: length(site), arcS: STARTER_ARC_S } }
  let clearanceM = Infinity
  const down = run(on, landingStart, ({ positionM }) => {
    const beside = length(sub(scale(normal(positionM), length(site)), site))
    if (beside > 100) clearanceM = Math.min(clearanceM, length(positionM) - terrain.radiusM - terrain.elevationM(positionM))
  })
  return { kind: down.kind, touchdownMps: down.speedMps, missM: length(sub(down.flight.motion.positionM, site)), clearanceM,
    planeDeg: turnRad * degrees, takeoffJ: takeoff.spentJ, planeJ: spentJ, landingJ: down.spentJ,
    thrustJ: takeoff.spentJ + spentJ + down.spentJ, totalS: takeoff.seconds + seconds + down.seconds }
}

/** Whether today's landing program still lands when its orbit is this much slower than the one takeoff leaves. */
export function landsFromSlowerOrbit(world: FlightWorld, terrain: Terrain, slowerMps: number) {
  const { flight } = run(world, readyForTakeoff(terrain.surfacePointM([0, 0]), world, SCOUT_FLIGHT.dryMassKg, 0))
  const { motion } = flight
  const velocityMps = sub(motion.velocityMps, scale(normal(motion.velocityMps), slowerMps))
  return run(world, { ...flight, motion: { ...motion, velocityMps }, program: { kind: 'landing' } }).kind === 'landed'
}

function run(world: FlightWorld, start: ShipFlight, watch: (motion: ShipFlight['motion']) => void = () => {}): Fly & { kind: string; speedMps: number } {
  let flight = start, quanta = 0, ticks = 0
  while (flight.program) {
    const waiting = flight.program.kind === 'landing' && !('ticks' in flight.program)
    const next = stepFlight(flight, world, waiting ? 1 : stepTicks, needed => { quanta += needed; return true })
    ticks += waiting ? 1 : stepTicks
    flight = next.flight
    watch(flight.motion)
    if (next.kind !== 'flying') return { kind: next.kind, flight, spentJ: quanta / 60, seconds: ticks / 60, speedMps: next.speedMps }
    if (ticks > 6 * 3600 * 60) throw Error('Landing never started')
  }
  return { kind: 'flying', flight, spentJ: quanta / 60, seconds: ticks / 60, speedMps: NaN }
}

/** Approved climate. The planet circles its star in the X-Y plane without spinning, so Z runs through its poles
 * and the starting zone lies on its equator. */
export function temperatureC(direction: Vec3, coldestC: number = climate.coldestC): number {
  const z = normal(direction)[2]
  return Math.round(climate.warmestC + (coldestC - climate.warmestC) * z * z)
}
export const temperatureHpPerS = (celsius: number) => Math.abs(celsius - 24) / 10

export interface Weather { readonly temperatureC: number; readonly radiation: number; readonly poison: number }
/** Seconds until something happens to a rested, fed character who stays outside in this gear, by the shared hazard rules. */
export function outing(weather: Weather, gear: readonly string[], limitS = 3600) {
  const rates = hazardRates([{ id: 'temperature', type: 'temperature', temperatureC: weather.temperatureC },
    { id: 'radiation', type: 'radiation', intensity: weather.radiation }, { id: 'poison', type: 'poison', intensity: weather.poison }])
  let hazards = { ...freshHazards(), modules: gear.map((id, slot) => {
    const { hazard, protection } = GEAR_DEFINITIONS[id]!
    return { id: `slot-${slot}`, type: hazard as HazardType, protection, remaining: '1000/1' }
  }) }
  let hurtS: number | undefined, brokenS: number | undefined, tick = 0
  let vitals = freshSurvival()
  while (vitals.health > 0 && tick < limitS * 60) {
    vitals = advanceSurvival(vitals, 1, survival => {
      const step = stepHazards(hazards, rates, survival)
      hazards = step.state
      const hurt = step.events.some(event => q.cmp(q.decode(event.damage), q.ZERO) > 0)
      if (hurt) hurtS ??= tick / 60
      if (step.events.some(event => event.destroyed.length)) brokenS ??= tick / 60
      return hurt
    }, METER / (3 * 3600 * 60))
    tick++
  }
  return { brokenS, hurtS, deadS: vitals.health > 0 ? undefined : tick / 60 }
}

/** Share of a sphere's surface that a scanner in orbit sees in detail on one lap, and at one moment from the ground. */
export function detailShares(radiusM: number, detailM: number = scanner.detailM) {
  const orbitM = radiusM + SCOUT_FLIGHT.orbitAltitudeM
  const swathe = (orbitM ** 2 + radiusM ** 2 - detailM ** 2) / (2 * orbitM * radiusM)
  return { lap: swathe <= 0 ? 1 : Math.sin(Math.acos(Math.min(1, swathe))), ground: Math.min(1, (detailM / radiusM) ** 2 / 4) }
}
export const scannerWatts = scanner.watts + scanner.pulseJ / scanner.pulseS
/** Days that a parked ship keeps its systems and scanner running before it is down to its emergency reserve. */
export const parkedDays = (chargeJ: number, watts = scannerWatts, ship: Candidate = candidate) =>
  (chargeJ - ship.emergencyReserveJ) / (ship.shipSystemsW + watts) / 86_400
export const crossingDays = (watts: number, distanceM = 3.0e11) =>
  crossing({ ...candidate, shipSystemsW: candidate.shipSystemsW + watts }, distanceM, forecastJ(candidate) - 1e9)?.days
