const assert = require('node:assert/strict')
const { before, test } = require('node:test')
const { freshGearBench } = require('../../dist/crafting/gear-bench')
const { freshFabricator } = require('../../dist/crafting/scoutFabricator')
const { openFlights } = require('../../dist/online/flights')
const { freshScoutModules } = require('../../dist/ship/scout-modules')
const { applyChange, captureOnline, emptyWorld, restoreOnline, stepMachines } = require('../../dist/online/region-state')
const { openWalking } = require('../../dist/online/walking')
const { emptyCoreFuelQueue } = require('../../dist/power/coreFuelQueue')
const { reserveFlight } = require('../../dist/power/powerLedger')
const { SCOUT_FUEL_CATALOG_VERSION } = require('../../dist/power/scoutFuelCatalog')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { worldEpochAfterTicks } = require('../../dist/world/epoch')

const fence = 3, shipId = 'scout', capacityQ = 60e9 * 60
let flights, frame, walking, reference
before(async () => {
  const { source, world, flight } = await openStarterCatalog()
  const { regionId, sites } = world.starter
  const [x, z] = sites[0].scout
  reference = flight.referenceEpoch
  frame = { version: 1, kind: 'planet-fixed', regionId, supportId: source.arrival.bodyId, position: source.terrain.surfacePointM([x, z]) }
  flights = openFlights(flight, source.sampleTtOffsetS(0).bodies[0].muM3PerS2)
  walking = openWalking({ regionId, planetId: source.arrival.bodyId, radiusM: source.terrain.radiusM, limitM: 79, surfacePointM: source.terrain.surfacePointM })
})
const at = tick => ({ regionId: frame.regionId, tick: String(tick), fence, epoch: worldEpochAfterTicks(reference, String(tick)) })
const machines = (freeQ = 45e9 * 60) => ({ power: { version: 1, revision: 0, capacityQ, safetyTargetQ: 0, freeQ, safetyQ: 0, reservations: [] },
  fuel: { catalogVersion: SCOUT_FUEL_CATALOG_VERSION, maxWatts: 20e6, converted: {}, queue: [...emptyCoreFuelQueue()] },
  systemsWatts: 5000, fabricator: freshFabricator(), bench: freshGearBench(), modules: freshScoutModules() })
function launched(reserveQ, tick = 0) {
  const ship = { shipId, frame, door: 'closed' }, ready = machines()
  const { state: power } = reserveFlight(ready.power, 0, 'thrust', reserveQ)
  return { ...emptyWorld, machineTick: String(tick), ships: { scout: { ...ship, flight: flights.prepare(ship, 'takeoff', 0, at(tick)) } },
    machines: { scout: { shipId, since: null, machines: { ...ready, power } } } }
}
const step = (state, tick) => flights.step(stepMachines(state, String(tick)), at(tick))
function run(state, from, to) {
  for (let tick = from + 1; tick <= to; tick++) state = step(state, tick)
  return state
}
const reserveQ = 40e9 * 60
const stored = ({ machines: { scout: { machines: { power } } } }) => power.freeQ + power.reservations.reduce((sum, entry) => sum + entry.remainingQ, 0)

test('thrust spends only what was set aside, and a checkpoint resumes the same flight', () => {
  const start = launched(reserveQ), later = run(start, 0, 600)
  const { scout: { flight } } = later.ships
  assert.equal(flight.program.kind, 'takeoff')
  assert.ok(flight.motion.positionM[1] > frame.position[1] + 1)
  const { power } = later.machines.scout.machines
  // Ship systems drew 5 kW from free charge, and thrust drew the rest from its own account.
  assert.equal(power.freeQ, 5e9 * 60 - 600 * 5000)
  assert.equal(stored(start) - stored(later) - 600 * 5000, later.thrust.scout.quanta)
  const restored = restoreOnline(captureOnline(run(start, 0, 300)))
  assert.deepEqual(run({ ...restored, machineTick: '300' }, 300, 600).ships, later.ships)
})

test('an outcome that settles while the ship flies loses no spent energy, live and in recovery', () => {
  const causal = run(launched(reserveQ), 0, 100)
  const outcome = { machines: [{ ...causal.machines.scout, since: { fence, tick: '100' } }], flown: [causal.ships.scout] }
  const onward = run({ ...causal, thrust: {} }, 100, 160)
  const settled = applyChange(onward, outcome)
  assert.equal(settled.ships.scout, onward.ships.scout)
  assert.equal(stored(settled), stored(onward))
  // Recovery starts from an earlier or a later checkpoint and flies on from the outcome.
  for (const checkpoint of [run(launched(reserveQ), 0, 40), onward]) {
    const recovered = flights.recover(applyChange({ ...restoreOnline(captureOnline(checkpoint)) }, outcome), at(160))
    // Only the rounding of the clock to whole nanoseconds may differ.
    const [flown, live] = [recovered, onward].map(({ ships }) => ships.scout.flight)
    assert.deepEqual([flown.tick, flown.program], [live.tick, live.program])
    assert.ok(Math.hypot(...flown.motion.positionM.map((value, axis) => value - live.motion.positionM[axis])) < 1e-6)
    // Machines earn and spend nothing for downtime, but thrust is paid.
    assert.equal(stored(recovered), stored(onward) + 60 * 5000)
  }
})

test('running out of energy ends the program, returns the rest and leaves the ship down where it fell', () => {
  let state = run(launched(3e7 * 60), 0, 6000)
  assert.deepEqual([state.ships.scout.flight.program, state.ships.scout.flight.down], [undefined, undefined])
  assert.deepEqual(state.machines.scout.machines.power.reservations, [])
  state = flights.recover(state, at(6000 + 3600 * 60))
  const { flight } = state.ships.scout
  assert.ok(flight.down.speedMps > 20)
  assert.deepEqual(flight.motion.velocityMps, [0, 0, 0])
  assert.equal(step(state, 6001 + 3600 * 60).ships.scout, state.ships.scout)
})

test('people walk aboard a ship in flight, and nobody enters its site or sees it once it is far away', () => {
  const person = (runId, frame) => ({ runId, accountId: runId, actorId: runId, sessionId: runId, connectionId: runId, presenceRevision: 0, fence, frame })
  const aboard = person('aboard', { ...frame, kind: 'ship-local', supportId: shipId, position: [0, 0, 1] })
  const other = person('other', { ...aboard.frame, position: [0, 0, 4.3] })
  const [x, y, z] = frame.position
  const beside = person('beside', { ...frame, position: [x - 12, y, z] })
  const state = { ...run(launched(reserveQ), 0, 6000), avatars: { aboard, beside, other },
    walks: { aboard: { connectionId: 'aboard', sequence: '1', direction: [0, 1] }, beside: { connectionId: 'beside', sequence: '1', direction: [1, 0] } } }
  let walked = state
  for (let tick = 0; tick < 600; tick++) walked = walking.walk(walked, fence, String(tick))
  const along = walked.avatars.aboard.frame.position[2]
  assert.ok(along > 1.5 && along < 4.3, 'stopped by the other person aboard')
  const reached = walked.avatars.beside.frame
  assert.equal(reached.kind, 'planet-fixed')
  assert.ok(reached.position[0] > x - 12 && reached.position[0] < x - 1, 'stopped at the closed site')
  const seen = viewer => {
    const near = walking.nearby(walked, fence, viewer, 200)
    return [near.avatars.map(({ runId }) => runId), near.ships.map(({ shipId }) => shipId)]
  }
  assert.deepEqual(seen(aboard), [['aboard', 'other'], [shipId]])
  assert.deepEqual(seen(walked.avatars.beside), [['beside'], []])
  assert.equal(walking.act(walked, fence, { connectionId: 'other', action: 'open', targetId: shipId + ':entry' }), null)
})
