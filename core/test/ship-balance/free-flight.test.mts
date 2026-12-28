import assert from 'node:assert/strict'
import test from 'node:test'
import { allocatePowerTick, reserveFlight, type PowerLedger } from '../../src/power/powerLedger.ts'
import { orbitRange, SCOUT_FLIGHT, SCOUT_TURN_RAD_PER_S, type FlightWorld } from '../../src/flight/scout-flight.ts'
import { SCOUT_MEETING } from '../../src/flight/meeting.ts'
import { coaster } from '../../src/flight/traffic.ts'
import { add, cross, dot, length, normal, scale, sub } from '../../src/world/vector.ts'
import { FREE_FLIGHT, forecastFree, isFreeProgram, stepFree, withinLimits, type FreeProgram } from '../../src/flight/free-flight.ts'
import { captureProgram, drift, flyFree, otherShip, outing, plans, scoutInOrbit } from './free-flight.mts'
import { openStarterSource, openStarterWorld } from './worlds.mts'

const starter = await openStarterWorld(), world: FlightWorld = { ...starter, muM3PerS2: starter.mu }, { terrain } = await openStarterSource()
const scout = scoutInOrbit(world, terrain), orbit = { kind: 'orbit' } as const
const minutes = (value: number) => value * 60

test('every free plan stays inside the limits, ends for its own reason and leads back to a landing', async () => {
  for (const { name, programs } of plans) for (const [massKg, delivered] of [[100_000, 0.9], [160_000, 1.1]] as const) {
    const { legs, back, landing } = await outing(world, scoutInOrbit(world, terrain, massKg), programs, { delivered })
    const cannot = /until|Stop above/.test(name) || name.startsWith('Sink')
    assert.equal(legs.at(-1)!.ended, cannot ? 'limits' : 'done', name)
    for (const leg of [...legs, back]) {
      assert(leg.safe, name)
      assert(leg.turnRadS <= SCOUT_TURN_RAD_PER_S * 1.001, name)
      assert.equal(leg.flight.spin, undefined, name)
    }
    assert.equal(back.ended, 'done', name)
    assert(landing, name)
    assert(back.energyJ < 0.2e9 && back.seconds < minutes(120), name)
  }
})

test('turning and thrust cost exactly what moved the ship', () => {
  const half = flyFree(world, scout, { kind: 'orient', frame: { kind: 'planet' }, direction: [-scout.heading[0], -scout.heading[1], -scout.heading[2]] }, undefined, { live: true })
  assert.equal(half.ended, 'done')
  // Half a turn at 5° per second, plus the time to start and stop it.
  assert(half.seconds > 36 && half.seconds < 50)
  assert(half.energyJ > 0 && half.energyJ < half.seconds * SCOUT_MEETING.sideW / 2)
  assert(dot(half.flight.heading, scout.heading) < -0.9999)

  for (const [massKg, mode, percent] of [[100_000, 'ahead', 10], [100_000, 'reverse', 10], [160_000, 'ahead', 5]] as const) {
    const start = scoutInOrbit(world, terrain, massKg)
    const facing = flyFree(world, start, { kind: 'orient', frame: orbit, direction: [mode === 'ahead' ? 1 : -1, 0, 0] }).flight
    const burn = flyFree(world, facing, { kind: 'burn', mode, percent, ticksLeft: 300 }, undefined, { live: true })
    const watts = (mode === 'ahead' ? SCOUT_FLIGHT.aheadW : SCOUT_FLIGHT.reverseW) * percent / 100
    assert.equal(burn.ended, 'done')
    assert.equal(burn.energyJ, watts * 5)
    // The same flight without thrust shows what gravity did.
    const free = flyFree(world, facing, { kind: 'coast', ticksLeft: 300 }, undefined, { live: true })
    assert.equal(free.energyJ, 0)
    const gained = sub(burn.flight.motion.velocityMps, free.flight.motion.velocityMps)
    assert(Math.abs(length(gained) / (burn.energyJ / massKg) - 1) < 0.001)
    // Reverse pushes backwards without turning the hull.
    assert(dot(normal(gained), facing.heading) * (mode === 'ahead' ? 1 : -1) > 0.9999)
    assert(dot(burn.flight.heading, facing.heading) > 0.999999)
  }
})

test('without energy a program ends where it is, and the ship is still safe', () => {
  const program: FreeProgram = { kind: 'velocity', frame: orbit, velocityMps: [300, 0, 0] }
  const whole = flyFree(world, scout, program)
  for (const share of [0, 0.0005, 0.3, 0.9]) {
    const cut = flyFree(world, scout, program, undefined, { budgetJ: whole.energyJ * share })
    assert.equal(cut.ended, 'unfunded')
    assert(cut.energyJ <= whole.energyJ * share)
    assert(withinLimits(cut.flight.motion, world, cut.flight.plan))
    if (!share) assert.deepEqual(cut.flight.heading, scout.heading)
    // A turn that nobody paid to stop goes on, and the next program can stop it.
    assert.equal(flyFree(world, cut.flight, captureProgram).ended, 'done')
  }
})

test('the shared ledger pays a program in whole quanta and never from the emergency reserve', () => {
  const safetyQ = 3e9 * 60, chargedQ = 45e9 * 60
  const ledger: PowerLedger = { version: 1, revision: 0, capacityQ: 60e9 * 60, safetyTargetQ: safetyQ, freeQ: chargedQ - safetyQ, safetyQ, reservations: [] }
  const reserved = reserveFlight(ledger, 0, 'flight', 20e6 * 60)
  assert(reserved.kind === 'accepted')
  let power = reserved.state, spentQ = 0
  let flight = { ...scout, program: { kind: 'burn', mode: 'ahead', percent: 10, ticksLeft: 216_000 } as FreeProgram } as Parameters<typeof stepFree>[0]
  while (flight.program) {
    flight = stepFree(flight, undefined, world, 1, quanta => {
      const paid = allocatePowerTick(power, power.revision, [{ consumerId: 'flight', eligibility: 'flight', priority: 0, watts: quanta, shortage: 'pause' }], { maxWatts: 0, availableQ: 0 })
      if (paid.spentQ !== quanta) return false
      power = paid.state
      spentQ += quanta
      return true
    }).flight
  }
  assert.equal(power.safetyQ, safetyQ)
  assert(spentQ > 0 && Number.isInteger(spentQ))
  assert.equal(power.freeQ + power.safetyQ + power.reservations.reduce((sum, { remainingQ }) => sum + remainingQ, 0), chargedQ - spentQ)
})

test('a forecast in longer steps ends like the live flight', () => {
  for (const { programs } of plans.slice(0, 5)) {
    let forecast = scout, live = scout
    for (const program of programs) {
      const [quick, slow] = [flyFree(world, forecast, program), flyFree(world, live, program, undefined, { live: true })]
      assert.equal(quick.ended, slow.ended)
      assert(Math.abs(quick.energyJ - slow.energyJ) <= 0.01 * slow.energyJ + 1e5)
      ;[forecast, live] = [quick.flight, slow.flight]
    }
    const [a, b] = [forecast, live].map(({ motion, plan }) => orbitRange(motion, world, plan)!)
    // One step of a forecast changes the velocity by 1 m/s at most.
    assert(Math.abs(a!.lowestM - b!.lowestM) < 5_000 && Math.abs(a!.highestM / b!.highestM - 1) < 0.02)
  }
})

test('a target that is lost ends the program, and a frame without one is refused', () => {
  const program: FreeProgram = { kind: 'velocity', frame: { kind: 'target', targetId: 'other' }, velocityMps: [0, 0, 0] }
  assert.equal(flyFree(world, scout, program).ended, 'target-lost')
  const met = flyFree(world, scout, program, otherShip(scout, world))
  assert.equal(met.ended, 'done')
})

test('no program comes near the speed of light, and an orbit at the limits stays clear of the ground', () => {
  const range = drift(world, starter.radiusM, FREE_FLIGHT.highestM, Math.PI / 2, 5, FREE_FLIGHT.lowestM)!
  assert(range.lowestM > 48_000 && range.lapS < 4 * 3600)
  const nearM = starter.radiusM + FREE_FLIGHT.lowestM, farM = starter.radiusM + FREE_FLIGHT.highestM
  const fastest = Math.sqrt(2 * starter.mu * farM / (nearM * (nearM + farM)))
  assert(fastest < 5_000)
})

const pause = async () => {}, flies = (forecast: Awaited<ReturnType<typeof forecastFree>>) => typeof forecast === 'object' && 'path' in forecast
const near = (id: string, motion: Pick<typeof scout.motion, 'positionM' | 'velocityMps'>) => coaster(id, { ...motion, epochS: scout.motion.epochS }, world)

test('a forecast shows the way of the live flight and the lap after it', async () => {
  const other = otherShip(scout, world), target = { kind: 'target', targetId: 'other' } as const
  for (const program of [{ kind: 'velocity', frame: orbit, velocityMps: [300, 0, 0] }, { kind: 'velocity', frame: target, velocityMps: [20, 0, 5] }, { kind: 'coast', ticksLeft: 60 * 3600 }] as const satisfies readonly FreeProgram[]) {
    const around = near('other', other), forecast = await forecastFree({ ...scout, program }, world, pause, { target: around })
    assert(typeof forecast === 'object' && 'path' in forecast)
    const flown = flyFree(world, scout, program, other, { live: true })
    assert(Math.abs(forecast.seconds - flown.seconds) < 2 && Math.abs(forecast.thrustQ / 60 - flown.energyJ) < 0.01 * flown.energyJ + 1e5)
    const [end, positionM] = forecast.path.at(-1)!, lap = forecast.lap.at(-1)!
    assert(Math.abs(end - forecast.seconds) < 0.01 && length(sub(positionM, flown.flight.motion.positionM)) < 200)
    assert(forecast.path.length <= 65 && forecast.lap.length <= 65)
    // After one lap it is back where the program ended, apart from what the star does.
    assert(length(sub(lap[1], positionM)) < 20_000)
  }
})

test('a flight that comes within 500 m of something is refused, now or a lap later', async () => {
  const { positionM: p, velocityMps: v } = scout.motion, up = normal(p), ahead = normal(v), fly = (program: FreeProgram, placeM: readonly [number, number], gainMps = 0) =>
    forecastFree({ ...scout, program }, world, pause, { others: [near('other', { positionM: add(p, add(scale(ahead, placeM[0]), scale(up, placeM[1]))), velocityMps: add(v, scale(ahead, gainMps)) })] })
  const faster: FreeProgram = { kind: 'velocity', frame: orbit, velocityMps: [50, 0, 0] }, turned = { ...scout, program: faster }
  assert.deepEqual(await fly(faster, [2_000, 0]), { inTheWay: 'other' })
  assert(flies(await fly(faster, [2_000, 5_000])))
  assert(flies(await fly(faster, [-2_000, 0])))
  // It meets the way again only after a lap: the other one stays where this ship started.
  const flown = await forecastFree(turned, world, pause) as Extract<Awaited<ReturnType<typeof forecastFree>>, { path: unknown }>, lapS = flown.lap.at(-1)![0]
  const back = { id: 'late', at: (epochS: number) => ({ positionM: epochS < scout.motion.epochS + lapS - 600 ? scale(p, 2) : flown.lap.at(-1)![1], velocityMps: [0, 0, 0] as const }) }
  assert.deepEqual(await forecastFree(turned, world, pause, { others: [back] }), { inTheWay: 'late' })
  // From closer it may turn, wait and move away, but not come closer.
  assert(flies(await fly({ kind: 'orient', frame: orbit, direction: [-1, 0, 0] }, [50, 0])))
  assert(flies(await fly(faster, [-50, 0])))
  assert.deepEqual(await fly(faster, [50, 0]), { inTheWay: 'other' })
})

test('a ship that the star pulled out of the limits can only fly back into them', () => {
  const { muM3PerS2: mu } = world, { siteM } = scout.plan, up = normal(scout.motion.positionM), ahead = cross(normal(cross(scout.motion.positionM, scout.motion.velocityMps)), up)
  for (const [lowestM, highestM] of [[45_000, 60_000], [49_500, 5_000_000], [60_000, 5_030_000]] as const) for (const angle of [0, 1.5, Math.PI, 4.5]) {
    const axisM = siteM + (lowestM + highestM) / 2, eccentricity = (highestM - lowestM) / 2 / axisM, momentum = Math.sqrt(mu * axisM * (1 - eccentricity ** 2))
    const r = momentum ** 2 / mu / (1 + eccentricity * Math.cos(angle))
    const start = { ...scout, motion: { ...scout.motion, positionM: scale(up, r), velocityMps: add(scale(up, mu / momentum * eccentricity * Math.sin(angle)), scale(ahead, momentum / r)) } }
    assert(!withinLimits(start.motion, world, start.plan))
    const back = flyFree(world, start, captureProgram)
    assert.equal(back.ended, 'done')
    assert(withinLimits(back.flight.motion, world, start.plan) && back.energyJ < 0.2e9)
  }
})

test('only programs inside the approved bounds are possible', () => {
  const still: FreeProgram = { kind: 'velocity', frame: { kind: 'target', targetId: 'other' }, velocityMps: [0, 0, 0] }
  assert(isFreeProgram(still) && isFreeProgram(captureProgram))
  for (const program of [{ ...still, velocityMps: [0, NaN, 0] }, { ...still, velocityMps: [0, 1e300, 0] }, { ...still, velocityMps: [0, 0] }, { ...still, frame: { kind: 'star' } }, { ...captureProgram, stage: 'round' }, { kind: 'warp' }]) {
    assert(!isFreeProgram(program as unknown as FreeProgram))
  }
})
