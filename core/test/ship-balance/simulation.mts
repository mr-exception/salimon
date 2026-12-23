import type { FlightState } from '../../src/flight/kernel.ts'
import { VesperSweepUncertainError } from '../../src/flight/vesper-flight-kernel.ts'
import { allocatePowerTick, configureSafetyReserve, reserveFlight, type PowerLedger } from '../../src/power/powerLedger.ts'
import { add, cross, dot, length, normal, rotateVector, scale, sub, type Vec3 } from '../../src/world/vector.ts'
import type { World } from './worlds.mts'

/** Starter values the owner approved on 2026-12-23, except the assumed turn rate. Live flight has the same values, and `scout-flight.test.mts` compares them. */
export interface Candidate {
  readonly dryMassKg: number
  readonly capacityJ: number
  readonly initialJ: number
  readonly generationW: number
  readonly aheadW: number
  readonly reverseW: number
  readonly shipSystemsW: number
  readonly emergencyReserveJ: number
  readonly quoteMargin: number
  readonly turnDegPerS: number
  readonly orbitAltitudeM: number
  readonly safeTouchdownMps: number
  readonly fuelJ: Readonly<Record<'mineral' | 'biomass', number>>
}

export const candidate: Candidate = {
  dryMassKg: 100_000, capacityJ: 60e9, initialJ: 45e9, generationW: 20e6,
  aheadW: 20e6, reverseW: 10e6, shipSystemsW: 5_000,
  emergencyReserveJ: 3e9, quoteMargin: 0.25, turnDegPerS: 5,
  orbitAltitudeM: 100_000, safeTouchdownMps: 5,
  fuelJ: { mineral: 500e6, biomass: 1e9 },
}

export interface Flight {
  readonly ascentS: number
  readonly stepS?: number
  /** Delivered impulse and real mass relative to what the flight program assumes. */
  readonly thrustScale?: number
  readonly massScale?: number
  /** Lose propulsion at this second of powered flight, counted across takeoff and landing. */
  readonly cutAtPoweredS?: number
  readonly budgetJ?: number
}

const climbM = 3_000, hoverM = 10, touchdownMps = 1
const quintic = (u: number) => u ** 3 * (10 - 15 * u + 6 * u * u)
const polar = (r: number, angle: number): Vec3 => [r * Math.sin(angle), r * Math.cos(angle), 0]

/** Fly up to a circular orbit, coast round it and land on the departure point, paying the shared ledger. */
export function roundTrip(world: World, ship: Candidate, flight: Flight) {
  const { radiusM, mu, gravityMps2, kernel } = world
  const { ascentS, stepS = 1 / 4, thrustScale = 1, massScale = 1, cutAtPoweredS = Infinity } = flight
  const orbitM = radiusM + ship.orbitAltitudeM, rate = Math.sqrt(mu / orbitM ** 3)
  // Vertical legs never need to push the ship down: peak braking or drop stays below 0.7 g.
  const verticalS = Math.sqrt(5.78 * climbM / (0.7 * gravityMps2))
  const massKg = ship.dryMassKg * massScale
  const maxTurn = ship.turnDegPerS * Math.PI / 180
  const quanta = (joules: number) => Math.floor(joules * 60)
  let power: PowerLedger = configureSafetyReserve({ version: 1, revision: 0, capacityQ: quanta(ship.capacityJ),
    safetyTargetQ: 0, freeQ: quanta(ship.initialJ), safetyQ: 0, reservations: [] }, 0, quanta(ship.emergencyReserveJ))
  const reserved = reserveFlight(power, power.revision, 'flight', quanta(flight.budgetJ ?? 20e9))
  if (reserved.kind !== 'accepted') throw Error('Unfunded test flight')
  power = reserved.state

  let state: FlightState = { frameId: world.frameId, epochS: 0, massKg, positionM: polar(radiusM + 0.5, 0), velocityMps: [0, 0, 0] }
  let heading: Vec3 = [0, 1, 0], poweredS = 0, thrustQ = 0, systemsQ = 0, contact = false, cut = false, short = false
  let peakW = 0, peakMps2 = 0, trackingM = 0

  function spend(watts: number, seconds: number) {
    const requests = [
      { consumerId: 'systems', eligibility: 'critical' as const, priority: 0, watts: Math.round(ship.shipSystemsW * 60 * seconds), shortage: 'degrade' as const },
      { consumerId: 'flight', eligibility: 'flight' as const, priority: 1, watts: Math.round(watts * 60 * seconds), shortage: 'pause' as const },
    ]
    const tick = allocatePowerTick(power, power.revision, requests, { maxWatts: 0, availableQ: 0 })
    power = tick.state
    const funded = Object.fromEntries(tick.grants.map(grant => [grant.consumerId, grant.fundedQ]))
    systemsQ += funded.systems!
    if (requests[1]!.watts && !funded.flight) short = true
    return funded.flight!
  }

  function advance(watts: number, direction: Vec3, seconds: number) {
    const fundedQ = spend(watts, seconds)
    const deliveredW = fundedQ / 60 * thrustScale / seconds, fundedJ = deliveredW * seconds
    const receipt = kernel.step(state, seconds, fundedJ > 0 ? { direction, powerW: deliveredW, fundedJ } : undefined)
    if (receipt.kind === 'rejected') throw Error(receipt.reason)
    state = receipt.state
    contact = receipt.kind === 'contact'
    thrustQ += fundedQ
    peakW = Math.max(peakW, fundedQ / 60 / seconds)
    peakMps2 = Math.max(peakMps2, deliveredW / massKg)
  }

  // Thrust follows the hull, which turns at the limited rate. Takeoff pushes Ahead, landing brakes with Reverse.
  function track(target: (t: number) => Vec3, seconds: number, mode: 1 | -1) {
    const d = 1 / 8, rating = mode === 1 ? ship.aheadW : ship.reverseW
    for (let t = 0; t < seconds && !contact && !cut; t += stepS) {
      if (poweredS >= cutAtPoweredS) { cut = true; break }
      const at = target(t), before = target(t - d), after = target(t + d)
      const wanted = add(add(scale(add(sub(before, scale(at, 2)), after), 1 / d ** 2),
        sub(scale(sub(at, state.positionM), 0.2), scale(sub(state.velocityMps, scale(sub(after, before), 1 / (2 * d))), 0.9))),
      scale(kernel.gravity(state.positionM, state.epochS), -1))
      const goal = scale(normal(wanted), mode)
      const turn = Math.atan2(length(cross(heading, goal)), dot(heading, goal))
      if (turn > 1e-9) heading = normal(rotateVector(heading, normal(cross(heading, goal)), Math.min(turn, maxTurn * stepS)))
      const direction = scale(heading, mode)
      const watts = Math.min(rating, Math.max(0, dot(wanted, direction)) * ship.dryMassKg)
      advance(watts, direction, stepS)
      poweredS += stepS
      trackingM = Math.max(trackingM, length(sub(target(t + stepS), state.positionM)))
    }
  }

  const arcAngle = (t: number) => { const u = Math.min(1, Math.max(0, t / ascentS)); return rate * ascentS * (u ** 3 - u ** 4 / 2) + rate * Math.max(0, t - ascentS) }
  const arcRadius = (t: number) => radiusM + climbM + (orbitM - radiusM - climbM) * quintic(Math.min(1, Math.max(0, t / ascentS)))
  const vertical = (from: number, to: number) => (t: number) => polar(from + (to - from) * quintic(Math.min(1, Math.max(0, t / verticalS))), 0)

  track(vertical(radiusM + 0.5, radiusM + climbM), verticalS, 1)
  track(t => polar(arcRadius(t), arcAngle(t)), ascentS, 1)
  const takeoffS = poweredS, takeoffJ = thrustQ / 60
  const r = length(state.positionM), specificEnergy = length(state.velocityMps) ** 2 / 2 - mu / r
  const momentum = length(cross(state.positionM, state.velocityMps))
  const eccentricity = Math.sqrt(Math.max(0, 1 + 2 * specificEnergy * momentum ** 2 / mu ** 2)), axis = -mu / (2 * specificEnergy)
  const orbit = { lowestM: axis * (1 - eccentricity) - radiusM, highestM: axis * (1 + eccentricity) - radiusM }

  let coastS = 0
  if (!cut && !contact) {
    // Start down where the planned arc begins, judged from the orbit actually reached.
    const start = state.epochS, startAngle = -arcAngle(ascentS)
    const angular = () => {
      const [x, y] = state.positionM, [vx, vy] = state.velocityMps, r = Math.hypot(x, y)
      return { r, angle: Math.atan2(x, y), radialMps: (x * vx + y * vy) / r, rate: (y * vx - x * vy) / r ** 2 }
    }
    const remaining = () => { const now = angular(); return ((startAngle - now.angle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) / now.rate }
    for (let left = remaining(); left > 1e-3 && !contact; left = left > 1 ? remaining() : 0) advance(0, heading, Math.min(1, left))
    coastS = state.epochS - start
    // Turn to face the braking burn before it starts, and fade the orbit's small errors out on the way down.
    heading = normal(state.velocityMps)
    const now = angular(), dr = now.r - orbitM, angleError = Math.atan2(Math.sin(now.angle - startAngle), Math.cos(now.angle - startAngle))
    const fade = (t: number, error: number, errorRate: number) => {
      const u = Math.min(1, Math.max(0, t / ascentS))
      return error * (1 - quintic(u)) + errorRate * ascentS * u * (1 - u) ** 3 * (1 + 3 * u)
    }
    track(t => polar(arcRadius(ascentS - t) + fade(t, dr, now.radialMps),
      fade(t, angleError, now.rate - rate) - arcAngle(ascentS - t)), ascentS, -1)
    track(vertical(radiusM + climbM, radiusM + hoverM), verticalS, -1)
    track(t => polar(radiusM + hoverM - touchdownMps * t, 0), hoverM * 3, -1)
  }
  if (cut) {
    // Nobody saves the ship. Follow gravity for up to two hours.
    for (let t = 0; t < 7200 && !contact; t += 1 / 2) {
      try { advance(0, heading, 1 / 2) } catch (error) {
        // The terrain sweep gives up only on a grazing pass within its error bound of the ground.
        if (!(error instanceof VesperSweepUncertainError)) throw error
        contact = true
      }
    }
  }
  return { world: world.id, takeoffS, takeoffJ, landingS: poweredS - takeoffS, landingJ: thrustQ / 60 - takeoffJ, coastS, orbit,
    peakW, peakMps2, trackingM, short, cut, contact, totalS: state.epochS, thrustJ: thrustQ / 60, systemsJ: systemsQ / 60,
    touchdownMps: length(state.velocityMps), siteErrorM: length(sub(state.positionM, polar(radiusM, 0))), power }
}
