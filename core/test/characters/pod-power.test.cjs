const assert = require('node:assert/strict')
const { test } = require('node:test')
const { POD_TICK_HZ, TEN_DAY_TICKS, startPodPower, servicePodPower, settlePodPowerTick, forecastPodSurvival } =
  require('../../dist/characters/pod-power.js')

const rating = { watts: 2, wearPerTick: 1, maximumDurability: TEN_DAY_TICKS + 1, priority: 1 }
const noGeneration = { maxWatts: 0, availableQ: 0 }
const battery = (freeQ, safetyQ = 0, reservations = []) => ({ version: 1, revision: 0,
  capacityQ: freeQ + safetyQ + reservations.reduce((sum, item) => sum + item.remainingQ, 0),
  safetyTargetQ: safetyQ, freeQ, safetyQ, reservations })
const load = (id, presence, custom = {}) => ({ pod: startPodPower(id, { ...rating, ...custom }),
  occupant: presence ? { runId: 'run-' + id, presence } : null })
const settle = (power, loads, previous = 0, other = [], generation = noGeneration) =>
  settlePodPowerTick(power, loads, other, generation, { previous: String(previous), tick: String(previous + 1) })

test('occupied pods independently draw exact life-support charge; partial grants never accrue wear', () => {
  const opening = battery(1, 2, [{ consumerId: 'flight', remainingQ: 10 }])
  const loads = [load('unassigned', null), load('b', 'online'), load('a', 'offline')]
  const result = settle(opening, loads)
  assert.deepEqual(result, settle(opening, loads))
  assert.equal(result.allocation.spentQ, 3)
  assert.equal(result.allocation.state.safetyQ, 0)
  assert.equal(result.allocation.state.reservations[0].remainingQ, 10)
  assert.deepEqual(result.outcomes.map(item => item.fundedQ), [0, 1, 2])
  assert.deepEqual(result.outcomes.map(item => item.load.pod.durability),
    [rating.maximumDurability, rating.maximumDurability, rating.maximumDurability - 1])
  assert.equal(result.outcomes[1].load.pod.operational, false)
  assert.equal(result.outcomes[1].failure, undefined)
  assert.throws(() => settle(opening, [loads[1], loads[1]]), /Duplicate/)
})

test('infrastructure pause is inert; first actual offline failure is terminal across restored power', () => {
  const loads = [load('offline', 'offline'), load('online', 'online')]
  const paused = settlePodPowerTick(battery(0), loads, [], noGeneration, null)
  assert.equal(paused.kind, 'paused')
  assert.deepEqual(paused.loads, loads)
  const failed = settle(battery(0), loads, 0, [], { maxWatts: 10, availableQ: 10 })
  assert.deepEqual(failed.outcomes[0].failure, { podId: 'offline', runId: 'run-offline', cause: 'power', tick: '1' })
  const restored = settle(battery(8), failed.outcomes.map(item => item.load), 1)
  assert.equal(restored.outcomes[0].failure, undefined)
  assert.equal(restored.outcomes[0].load.pod.operational, false)
  assert.equal(restored.outcomes[1].load.pod.operational, true)
  assert.throws(() => settlePodPowerTick(battery(3), loads, [], noGeneration, { previous: '1', tick: '7' }), /Nonconsecutive/)
})

test('zero durability requires repair online and emits wear death offline on the same funded tick', () => {
  const loaded = [load('offline', 'offline', { maximumDurability: 1 }), load('online', 'online', { maximumDurability: 1 })]
  const exhausted = settle(battery(4), loaded)
  const [offline, online] = exhausted.outcomes
  assert.equal(offline.failure.cause, 'wear')
  assert.equal(offline.failure.tick, '1')
  assert.equal(online.load.pod.durability, 0)
  assert.equal(online.failure, undefined)
  const broken = settle(battery(5), [online.load], 1)
  assert.equal(broken.outcomes[0].fundedQ, 0)
  const upgraded = servicePodPower(online.load.pod, { ...rating, watts: 1 }, 0)
  assert.equal(upgraded.durability, 0)
  const repaired = servicePodPower(upgraded, upgraded.rating, 10)
  const resumed = settle(battery(2), [{ ...online.load, pod: repaired }], 2)
  assert.equal(resumed.outcomes[0].fundedQ, 1)
  assert.equal(resumed.outcomes[0].load.pod.durability, 9)
  assert.equal(resumed.outcomes[0].load.pod.operational, true)
})

test('starter candidate meets ten full days with existing 2 MJ capacity; exact energy and wear boundaries differ', () => {
  const full = battery(2_000_000 * POD_TICK_HZ)
  for (const watts of [1, 2]) {
    const target = load('starter', 'online', { watts })
    const bounded = forecastPodSurvival(full, [target], 'starter', [{ ticks: TEN_DAY_TICKS + 1, other: [] }], 0)
    assert.equal(bounded.survivedTicks, TEN_DAY_TICKS)
    assert.equal(bounded.firstFailureTick, TEN_DAY_TICKS + 1)
    assert.equal(bounded.cause, 'wear')
  }
  const upgraded = load('starter', 'online', { maximumDurability: 61_000_000 })
  const energy = forecastPodSurvival(full, [upgraded], 'starter', [{ ticks: 60_000_002, other: [] }], 0)
  assert.equal(energy.firstFailureTick, 60_000_001)
  assert.equal(energy.cause, 'power')
  const almost = forecastPodSurvival(battery(TEN_DAY_TICKS * 2 - 1), [upgraded], 'starter',
    [{ ticks: TEN_DAY_TICKS, other: [] }], 0)
  assert.equal(almost.firstFailureTick, TEN_DAY_TICKS)
})

test('forecast matches sequential ledger execution with active load, scheduled flight and competing pods', () => {
  const ordinary = { consumerId: 'fab', eligibility: 'ordinary', priority: 1, shortage: 'pause', watts: 3 }
  const flight = { consumerId: 'flight', eligibility: 'flight', priority: 1, shortage: 'pause', watts: 3 }
  const phases = [{ ticks: 3, other: [ordinary] }, { ticks: 10, other: [flight, ordinary] }]
  const loads = [load('a', 'offline', { maximumDurability: 4 }), load('b', 'offline')]
  const opening = battery(20, 6, [{ consumerId: 'flight', remainingQ: 15 }])
  const forecast = forecastPodSurvival(opening, loads, 'b', phases, 1)
  let power = opening, current = loads, tick = 0, firstFailure
  for (const phase of phases) {
    for (let i = 0; i < phase.ticks && !firstFailure; i++) {
      const settled = settle(power, current, tick++, phase.other)
      power = settled.allocation.state
      current = settled.outcomes.map(item => item.load)
      firstFailure = settled.outcomes[1].failure
    }
    if (firstFailure) break
  }
  assert.ok(firstFailure)
  assert.equal(forecast.firstFailureTick, tick)
  assert.equal(forecast.cause, firstFailure.cause)
  assert.equal(forecast.lowReserve, true)
  const short = forecastPodSurvival(opening, loads, 'b', phases.slice(0, 1), 0)
  assert.equal(short.uncertain, true)
  assert.equal(short.firstFailureTick, null)
})
