import assert from 'node:assert/strict'
import test from 'node:test'
import { forecastFlight, orbitRange, readyForTakeoff, SCOUT_FLIGHT, SCOUT_TURN_RAD_PER_S, STARTER_ARC_S, stepFlight,
  type FlightWorld, type FundThrust, type ShipFlight } from '../../src/flight/scout-flight.ts'
import { dot, length, scale, sub, type Vec3 } from '../../src/world/vector.ts'
import { candidate, roundTrip } from './simulation.mts'
import { robustTrip } from './study.mts'
import { openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld()
const world: FlightWorld = { ...starter, muM3PerS2: starter.mu }
const site: Vec3 = [40, Math.sqrt(starter.radiusM ** 2 - 40 ** 2 - 30 ** 2), 30]
const massKg = SCOUT_FLIGHT.dryMassKg, epochS = 3e7
const ready = (kg: number = massKg) => readyForTakeoff(site, world, kg, epochS)
const pause = async () => {}
const land = (flight: ShipFlight): ShipFlight => ({ ...flight, program: { kind: 'landing' } })
/** Real engines that deliver a little more or less than the program asked and paid for. */
const engines = (factor: number): FlightWorld => ({ ...world, kernel: { ...world.kernel,
  step: (state, seconds, thrust) => world.kernel.step(state, seconds, thrust && { ...thrust, powerW: thrust.powerW * factor, fundedJ: thrust.powerW * factor * seconds }) } })

function fly(start: ShipFlight, on = world, step = 1, fund: FundThrust = () => true) {
  let flight = start, spentQ = 0, turned = 0, ticks = 0
  while (flight.program) {
    const next = stepFlight(flight, on, step, quanta => fund(quanta) && ((spentQ += quanta), true))
    turned = Math.max(turned, Math.acos(Math.min(1, dot(flight.heading, next.flight.heading))) / (step / 60))
    flight = next.flight
    ticks += step
    if (next.kind !== 'flying') return { ...next, spentQ, turned, ticks }
  }
  return { kind: 'flying' as const, flight, spentQ, turned, ticks, speedMps: NaN }
}
function coast(start: ShipFlight, seconds: number) {
  let flight = start
  for (let second = 0; second < seconds; second++) {
    const next = stepFlight(flight, world, 60, () => assert.fail('A free orbit costs nothing'))
    assert.equal(next.kind, 'flying')
    flight = next.flight
  }
  return flight
}

test('the live program keeps the values and energy of the approved balance', async () => {
  assert.deepEqual([SCOUT_FLIGHT.dryMassKg, SCOUT_FLIGHT.aheadW, SCOUT_FLIGHT.reverseW, SCOUT_FLIGHT.orbitAltitudeM, SCOUT_FLIGHT.maxTouchdownMps, SCOUT_FLIGHT.budget],
    [candidate.dryMassKg, candidate.aheadW, candidate.reverseW, candidate.orbitAltitudeM, candidate.safeTouchdownMps, 1 + candidate.quoteMargin])
  assert(Math.abs(SCOUT_TURN_RAD_PER_S * 180 / Math.PI - candidate.turnDegPerS) < 1e-9)
  assert.equal(robustTrip(starter, candidate)?.ascentS, STARTER_ARC_S)
  const study = roundTrip(starter, candidate, { ascentS: STARTER_ARC_S })
  const up = await forecastFlight(ready(), world, pause)
  assert(up && Math.abs(up.thrustQ / 60 / study.takeoffJ - 1) < 0.002)
  assert.equal(up.reserveQ, Math.ceil(up.thrustQ * 1.25))
})

test('a Scout takes off into its orbit at 60 Hz and lands on the site it left, as forecast', async () => {
  const takeoff = await forecastFlight(ready(), world, pause)
  const up = fly(ready())
  assert.equal(up.flight.orbiting, true)
  assert(Math.abs(up.spentQ / takeoff!.thrustQ - 1) < 0.002)
  assert(up.turned <= SCOUT_TURN_RAD_PER_S * 1.0001)
  const range = orbitRange(up.flight.motion, world, up.flight.plan)!
  assert(range.lowestM > 99_000 && range.highestM < 101_000)

  const forecast = await forecastFlight(land(up.flight), world, pause)
  const down = fly(land(up.flight))
  assert.equal(down.kind, 'landed')
  assert(down.speedMps < 1.1 && Math.abs(down.speedMps - forecast!.touchdownMps!) < 0.1)
  assert(length(sub(down.flight.motion.positionM, site)) < 0.01)
  assert(down.spentQ < forecast!.reserveQ && Math.abs(down.ticks / 60 - forecast!.seconds) < 2)
})

test('five percent errors in mass and thrust, or a day in orbit, still end on the site within the set-aside energy', async () => {
  for (const [kg, factor] of [[0.95, 1.05], [1.05, 0.95]] as const) {
    const on = engines(factor)
    // The program believes the ship has its nominal mass.
    const heavy = { ...on, kernel: { ...on.kernel, step: (state: Parameters<typeof on.kernel.step>[0], seconds: number, thrust?: Parameters<typeof on.kernel.step>[2]) => {
      const step = on.kernel.step({ ...state, massKg: state.massKg * kg }, seconds, thrust)
      return step.kind === 'rejected' ? step : { ...step, state: { ...step.state, massKg: state.massKg } }
    } } }
    const up = fly(ready(), heavy, 15)
    assert.equal(up.flight.orbiting, true)
    assert(up.spentQ < (await forecastFlight(ready(), world, pause))!.reserveQ)
    const forecast = await forecastFlight(land(up.flight), world, pause)
    const down = fly(land(up.flight), heavy)
    assert.equal(down.kind, 'landed')
    assert(down.spentQ < forecast!.reserveQ)
  }
  const later = coast(fly(ready(), world, 15).flight, 86_400)
  assert.equal(later.orbiting, true)
  assert.equal(fly(land(later)).kind, 'landed')
})

test('without energy the ship keeps its momentum and falls, and a flight that cannot end safely has no forecast', async () => {
  let paid = 0
  const cut = fly(ready(), world, 1, () => paid++ < 3600)
  assert.equal(cut.flight.program, undefined)
  assert.equal(cut.flight.orbiting, undefined)
  assert(length(cut.flight.motion.velocityMps) > 10)
  let next = stepFlight(cut.flight, world, 30, () => assert.fail('No program, no thrust'))
  while (next.kind === 'flying') next = stepFlight(next.flight, world, 30, () => assert.fail('No program, no thrust'))
  assert.equal(next.kind, 'contact')
  assert(next.speedMps > 20)
  assert.equal(await forecastFlight(ready(10_000_000), world, pause), null)
  const backwards = land(fly(ready(), world, 15).flight)
  assert.equal(await forecastFlight({ ...backwards, motion: { ...backwards.motion, velocityMps: scale(backwards.motion.velocityMps, -1) } }, world, pause), null)
})
