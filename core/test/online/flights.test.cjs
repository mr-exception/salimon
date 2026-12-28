const assert = require('node:assert/strict')
const { before, test } = require('node:test')
const { freshGearBench } = require('../../dist/crafting/gear-bench')
const { freshFabricator } = require('../../dist/crafting/scoutFabricator')
const { flightStatus, openFlights } = require('../../dist/online/flights')
const { energyLeft, freshScoutModules, SCOUT_MODULE_BALANCE, wearByEnergy } = require('../../dist/ship/scout-modules')
const { applyChange, captureOnline, emptyWorld, restoreOnline, stepMachines, stepOnline } = require('../../dist/online/region-state')
const { openWalking } = require('../../dist/online/walking')
const { emptyCoreFuelQueue } = require('../../dist/power/coreFuelQueue')
const { releaseFlight, reserveFlight } = require('../../dist/power/powerLedger')
const { SCOUT_FUEL_CATALOG_VERSION } = require('../../dist/power/scoutFuelCatalog')
const { openStarterCatalog } = require('../../dist/world/catalog')
const { openGround } = require('../../dist/world/ground')
const { worldEpochAfterTicks } = require('../../dist/world/epoch')

const fence = 3, shipId = 'scout', capacityQ = 60e9 * 60
let flights, frame, walking, reference, station
before(async () => {
  const { source, world, flight, station: published } = await openStarterCatalog()
  station = published
  const { regionId, sites } = world.starter
  const [x, z] = sites[0].scout
  reference = flight.referenceEpoch
  frame = { version: 1, kind: 'planet-fixed', regionId, supportId: source.arrival.bodyId, position: source.terrain.surfacePointM([x, z]) }
  flights = openFlights(flight, source.sampleTtOffsetS(0).bodies[0].muM3PerS2, station)
  walking = openWalking({ regionId, station, planetId: source.arrival.bodyId, groundM: source.terrain.groundM,
    ground: openGround({ radiusM: source.terrain.radiusM, zoneLimitM: 79, outerLimitM: 600 }) })
})
const at = tick => ({ regionId: frame.regionId, tick: String(tick), fence, epoch: worldEpochAfterTicks(reference, String(tick)) })
const machines = (freeQ = 45e9 * 60) => ({ power: { version: 1, revision: 0, capacityQ, safetyTargetQ: 0, freeQ, safetyQ: 0, reservations: [] },
  fuel: { catalogVersion: SCOUT_FUEL_CATALOG_VERSION, maxWatts: 20e6, converted: {}, queue: [...emptyCoreFuelQueue()] },
  systemsWatts: 5000, fabricator: freshFabricator(), bench: freshGearBench(), modules: freshScoutModules() })
function launched(reserveQ, tick = 0, position = frame.position) {
  const ship = { shipId, frame: { ...frame, position }, door: 'closed' }, ready = machines()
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
  assert.deepEqual(settled.machines.scout.machines.modules, onward.machines.scout.machines.modules)
  // Recovery starts from an earlier or a later checkpoint and flies on from the outcome.
  for (const checkpoint of [run(launched(reserveQ), 0, 40), onward]) {
    const recovered = flights.recover(applyChange({ ...restoreOnline(captureOnline(checkpoint)) }, outcome), at(160))
    // Only the rounding of the clock to whole nanoseconds may differ.
    const [flown, live] = [recovered, onward].map(({ ships }) => ships.scout.flight)
    assert.deepEqual([flown.tick, flown.program], [live.tick, live.program])
    assert.ok(Math.hypot(...flown.motion.positionM.map((value, axis) => value - live.motion.positionM[axis])) < 1e-6)
    // Machines earn and spend nothing for downtime, but thrust is paid.
    assert.equal(stored(recovered), stored(onward) + 60 * 5000)
    assert.deepEqual(recovered.machines.scout.machines.modules, onward.machines.scout.machines.modules)
  }
})

test('recovery flies a landing that still waits in orbit in long steps, and still lands it on its site', async () => {
  const { source, flight } = await openStarterCatalog()
  let steps = 0
  const counted = openFlights({ ...flight, step: (...values) => { steps++; return flight.step(...values) } }, source.sampleTtOffsetS(0).bodies[0].muM3PerS2, station)
  const orbit = counted.recover(launched(reserveQ), at(600 * 60))
  const { scout } = orbit.ships, { power } = orbit.machines.scout.machines
  const { state: reserved } = reserveFlight(power, power.revision, 'thrust', 10e9 * 60)
  const waiting = { ...orbit, ships: { scout: { ...scout, flight: counted.prepare(scout, 'landing', 0, at(600 * 60)) } },
    machines: { scout: { ...orbit.machines.scout, machines: { ...orbit.machines.scout.machines, power: reserved } } } }
  steps = 0
  const later = 1200 * 60, live = run(waiting, 600 * 60, later)
  const recovered = counted.recover(waiting, at(later))
  assert.equal(steps, 600)
  const [a, b] = [recovered, live].map(({ ships }) => ships.scout.flight)
  assert.deepEqual([a.tick, a.program, a.orbiting], [b.tick, { kind: 'landing' }, true])
  assert.ok(Math.hypot(...a.motion.positionM.map((value, axis) => value - b.motion.positionM[axis])) < 1)
  const { machines: { scout: { machines: after } }, ships } = counted.recover(waiting, at(6000 * 60))
  assert.deepEqual(ships.scout, { shipId, frame, door: 'closed' })
  assert.deepEqual(after.power.reservations, [])
  assert.ok(after.power.freeQ > reserved.freeQ && after.power.freeQ < power.freeQ)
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

test('a program ends early only where the ship stays whole, and returns its energy from that tick', () => {
  const at100 = run(launched(reserveQ), 0, 100), low = run(at100, 100, 200), high = run(low, 200, 3000)
  assert.equal(flights.cancel(high.ships.scout.flight), null)
  // One metre up, the ship falls back onto its site unharmed.
  const { flight } = at100.ships.scout, free = flights.cancel(flight)
  assert.equal(free.program, undefined)
  assert.deepEqual(free.motion, flight.motion)
  assert.equal(flights.cancel(free), null)
  const { scout } = at100.machines
  const { state: power } = releaseFlight(scout.machines.power, scout.machines.power.revision, 'thrust')
  const outcome = { ships: [{ ...at100.ships.scout, flight: free }], machines: [{ ...scout, since: { fence, tick: '100' }, machines: { ...scout.machines, power } }] }
  // The program kept burning while the outcome settled. That flight never happened.
  const settled = applyChange(run({ ...at100, thrust: {} }, 100, 160), outcome)
  assert.equal(stored(settled), stored(at100) - 60 * 5000)
  assert.deepEqual(settled.machines.scout.machines.modules, scout.machines.modules)
  const down = run(settled, 160, 600)
  assert.equal(down.ships.scout.flight, undefined)
  assert.equal(stored(down), stored(settled) - 440 * 5000)
})

test('a hard contact settles as one crash before anything else, and a contact at 20 m/s does not', () => {
  const landed = launched(reserveQ), { flight } = landed.ships.scout
  const { program, ...free } = flight
  const crash = speedMps => stepOnline({ ...landed, ships: { scout: { ...landed.ships.scout, flight: { ...free, down: { speedMps } } } },
    queue: [{ kind: 'intent', token: 'later', intent: { kind: 'eat' } }] }, at(1), [], new Set())
  assert.deepEqual(crash(20.01).effects[0].payload.request, { kind: 'crash', shipId, tick: '0' })
  assert.equal(crash(20.01).state.queue.length, 1)
  assert.equal(crash(20).effects[0].payload.request.token, 'later')
  const storage = { other: [{ shipId, containerId: 'hold' }, { shipId: 'else', containerId: 'hold' }] }
  const gone = applyChange({ ...landed, storage }, { removed: [], destroyed: [shipId] })
  assert.deepEqual([gone.ships, gone.machines, gone.storage], [{}, {}, { other: [storage.other[1]] }])
})

test('thrust wears the thrusters by exactly its energy, and worn-out thrusters end the program', () => {
  const lifeQ = SCOUT_MODULE_BALANCE.thrusterLifeJ * 60, wear = state => state.machines.scout.machines.modules
  const start = launched(reserveQ), later = run(start, 0, 600), used = later.thrust.scout.quanta
  assert.ok(used > 0)
  assert.equal(energyLeft(wear(later), 'thruster'), lifeQ - used)
  // Leave exactly the wear for these ten seconds. The eleventh second has no thrust.
  const { scout } = start.machines
  const worn = { ...start, machines: { scout: { ...scout, machines: { ...scout.machines, modules: wearByEnergy(wear(start), 'thruster', lifeQ - used) } } } }
  const spent = run(worn, 0, 600)
  assert.deepEqual(spent.ships, later.ships)
  assert.equal(energyLeft(wear(spent), 'thruster'), 0)
  const after = step(spent, 601)
  assert.equal(after.ships.scout.flight.program, undefined)
  assert.deepEqual(after.machines.scout.machines.power.reservations, [])
  // Coasting costs no wear.
  const coasting = run(later, 600, 601)
  const { program, ...free } = coasting.ships.scout.flight
  const drifting = { ...coasting, ships: { scout: { ...coasting.ships.scout, flight: free } } }
  assert.equal(wear(run(drifting, 601, 700)).thruster, wear(drifting).thruster)
})

test('a landing on another site turns the orbit, holds the site and leaves the ship standing there', async () => {
  const { source: { terrain } } = await openStarterCatalog()
  const orbit = flights.recover(launched(reserveQ), at(600 * 60)), { scout } = orbit.ships
  const begin = site => {
    const { state: power } = reserveFlight(orbit.machines.scout.machines.power, orbit.machines.scout.machines.power.revision, 'thrust', 10e9 * 60)
    return { ...orbit, ships: { scout: { ...scout, flight: flights.prepare(scout, 'landing', 0, at(600 * 60), site) } },
      machines: { scout: { ...orbit.machines.scout, machines: { ...orbit.machines.scout.machines, power } } } }
  }
  // The poles of this orbit, places along it, and ground close to the zone.
  for (const direction of [[0, 0, 1], [0, 0, -1], [-1, 0, 0], [.01, .01, 1], [-.2, -.7, .7], [0, 1, .0003]]) {
    const site = terrain.groundM(direction), started = begin(site)
    const { flight } = started.ships.scout, forecast = await flights.forecast(flight)
    assert.ok(forecast.touchdownMps < 1.1 && forecast.thrustQ < 1.5e9 * 60, `${direction}`)
    const end = Math.ceil(forecast.seconds * 60)
    const waiting = flights.recover(started, at(600 * 60 + 60))
    assert.deepEqual(waiting.ships.scout.flight.site, site)
    const landed = flights.recover(started, at(600 * 60 + end + 1200))
    assert.deepEqual(landed.ships.scout, { shipId, door: 'closed', frame: { ...frame, position: site } })
    const usedQ = stored(started) - stored(landed)
    assert.ok(Math.abs(usedQ / forecast.thrustQ - 1) < .02, `${direction}: ${usedQ / forecast.thrustQ}`)
    assert.ok(flights.prepare(landed.ships.scout, 'takeoff', 0, at(0)))
  }

  // A burn of single ticks is the same live, in recovery and through a checkpoint.
  const site = terrain.groundM([.6, .6, .5]), started = begin(site)
  let burning = started, tick = 600 * 60
  while (burning.ships.scout.flight.program.turning !== 'burn') burning = flights.recover(burning, at(tick += 60))
  assert.equal(flights.cancel(burning.ships.scout.flight)?.site, undefined)
  const live = run({ ...burning, machineTick: String(tick) }, tick, tick + 60)
  const resumed = flights.recover(restoreOnline(captureOnline(burning)), at(tick + 60))
  const [a, b] = [live, resumed].map(({ ships }) => ships.scout.flight)
  assert.deepEqual([a.program, a.site], [b.program, b.site])
  assert.ok(Math.hypot(...a.motion.velocityMps.map((value, axis) => value - b.motion.velocityMps[axis])) < 1e-6)
  // Called off while it still waits, the ship is free to go anywhere.
  const free = flights.cancel(started.ships.scout.flight)
  assert.deepEqual([free.site, free.program, free.orbiting], [undefined, undefined, true])
})

test('a landing stays steady on its way from any site to any other', async () => {
  const { source: { terrain } } = await openStarterCatalog()
  const land = async ({ ships: { scout } }, site, tick) => {
    const flight = flights.prepare(scout, 'landing', 0, at(tick), site), forecast = await flights.forecast(flight)
    assert.ok(forecast?.touchdownMps < 1.1, `${scout.frame.position} to ${site}`)
    return { flight, forecast }
  }
  const tick = 600 * 60
  // The hull once started to swing on these ways, because the first gentle braking changed its direction with every error.
  for (const direction of [[.7, .7, .1], [.01, .02, 1], [.6, .64, -.48], [-.53, -.21, -.82], [.83, .56, .09]]) {
    await land(flights.recover(launched(reserveQ, 0, terrain.groundM(direction)), at(tick)), frame.position, tick)
  }
  // Abreast of a site the ship's velocity already suits the plane over that site, but its orbit still has to turn.
  const orbit = flights.recover(launched(reserveQ), at(tick)), { positionM: p, velocityMps: v } = orbit.ships.scout.flight.motion
  const beside = [p[1] * v[2] - p[2] * v[1], p[2] * v[0] - p[0] * v[2], p[0] * v[1] - p[1] * v[0]]
  const site = terrain.groundM(p.map((value, axis) => value / Math.hypot(...p) + .15 * beside[axis] / Math.hypot(...beside)))
  assert.equal((await land(orbit, site, tick)).flight.program.turning, 'wait')
})

/** Two ships in one orbit: `scout` took off five minutes before `other`. Both have energy set aside. */
function pair() {
  const second = 300 * 60, tick = second + 660 * 60
  const first = flights.recover(launched(reserveQ), at(tick)), [x, y, z] = frame.position
  const late = flights.recover(launched(reserveQ, second, [x + 60, y, z]), at(tick))
  // Flights of a later start begin at their own tick.
  const ship = { ...first.ships.scout, shipId: 'other', flight: late.ships.scout.flight }
  return { tick, state: { ...first, ships: { scout: first.ships.scout, other: ship }, machines: { ...first.machines, other: { ...late.machines.scout, shipId: 'other' } } } }
}
function sent(state, shipId, flight, quanta) {
  const live = state.machines[shipId], { state: power } = reserveFlight(live.machines.power, live.machines.power.revision, 'thrust', quanta)
  return { ...state, ships: { ...state.ships, [shipId]: { ...state.ships[shipId], flight } },
    machines: { ...state.machines, [shipId]: { ...live, machines: { ...live.machines, power } } } }
}
const apart = ({ scout, other }, key = 'positionM') => Math.hypot(...scout.flight.motion[key].map((value, axis) => value - other.flight.motion[key][axis]))
const total = (state, id = 'scout') => state.machines[id].machines.power.freeQ + state.machines[id].machines.power.reservations.reduce((sum, { remainingQ }) => sum + remainingQ, 0)

test('a ship meets another one in orbit and waits beside it for the forecast energy, also through a restart', async () => {
  const { tick, state } = pair()
  assert.deepEqual([state.ships.scout, state.ships.other].map(({ flight }) => flightStatus(flight)), ['orbit', 'orbit'])
  assert.ok(apart(state.ships) > 100_000)
  assert.deepEqual([flights.meet(state.ships.scout, 'scout', state.ships), flights.meet(state.ships.scout, undefined, state.ships)], ['unavailable', 'unavailable'])
  const flight = flights.meet(state.ships.scout, 'other', state.ships), forecast = await flights.forecast(flight, state.ships)
  assert.ok(forecast.thrustQ > .1e9 * 60 && forecast.thrustQ < 4e9 * 60 && forecast.reserveQ > forecast.thrustQ * 1.25)
  const begun = sent(state, 'scout', flight, forecast.reserveQ)
  // A third ship would wait at the same place, and a ship on its way cannot be met.
  assert.equal(flights.meet({ ...state.ships.scout, shipId: 'third' }, 'other', begun.ships), 'occupied')
  assert.equal(flights.meet(begun.ships.other, 'scout', begun.ships), 'unavailable')
  assert.throws(() => flights.meet(begun.ships.scout, 'other', begun.ships))

  const arrival = tick + Math.ceil(forecast.seconds) * 60
  const half = flights.recover(restoreOnline(captureOnline(begun)), at(tick + Math.ceil(forecast.seconds / 2) * 60))
  assert.equal(flightStatus(half.ships.scout.flight), 'meeting')
  // The last seconds fly live, one tick at a time.
  const close = flights.recover(restoreOnline(captureOnline(half)), at(arrival - 20 * 60))
  const there = run({ ...close, machineTick: String(arrival - 1200) }, arrival - 1200, arrival + 600)
  assert.equal(flightStatus(there.ships.scout.flight), 'holding')
  assert.ok(Math.abs(apart(there.ships) - 50) < .5 && apart(there.ships, 'velocityMps') < .1, `${apart(there.ships)}`)
  const usedQ = total(begun) - total(close)
  assert.ok(Math.abs(usedQ / forecast.thrustQ - 1) < .02, `${usedQ / forecast.thrustQ}`)
  // It stays there while Core is down, almost for nothing.
  const later = flights.recover(there, at(arrival + 6 * 3600 * 60))
  assert.ok(Math.abs(apart(later.ships) - 50) < .5 && total(there) - total(later) < 6 * 3600 * 60 * 10)

  // The pilot can end it at any time.
  const free = flights.cancel(later.ships.scout.flight)
  assert.deepEqual([free.program, free.orbiting], [undefined, true])
  const ended = { ...later.ships, scout: { ...later.ships.scout, flight: free } }
  assert.equal(flights.meet(ended.scout, 'other', ended).program.kind, 'meeting')
  // On the way it first returns to a round orbit.
  const back = flights.cancel(half.ships.scout.flight)
  assert.deepEqual(back.program, { kind: 'settling' })
  assert.equal(flights.cancel(back), null)
  assert.equal(flightStatus(flights.recover({ ...half, ships: { ...half.ships, scout: { ...half.ships.scout, flight: back } } }, at(arrival + 7200 * 60)).ships.scout.flight), 'orbit')
})

test('ships that two outcomes left at different ticks still meet', async () => {
  const { tick, state } = pair(), flight = flights.meet(state.ships.scout, 'other', state.ships), forecast = await flights.forecast(flight, state.ships)
  const begun = sent(state, 'scout', flight, forecast.reserveQ), middle = tick + Math.ceil(forecast.seconds / 2) * 60
  const half = flights.recover(begun, at(middle)), ahead = flights.recover(begun, at(middle + 240))
  for (const ships of [{ ...half.ships, other: ahead.ships.other }, { ...ahead.ships, other: half.ships.other }]) {
    const { ships: arrived } = flights.recover({ ...half, ships }, at(tick + Math.ceil(forecast.seconds + 60) * 60))
    assert.deepEqual([arrived.scout.flight.tick, flightStatus(arrived.scout.flight)], [arrived.other.flight.tick, 'holding'])
    assert.ok(Math.abs(apart(arrived) - 50) < .5)
  }
})

test('a ship that loses the one it was meeting returns to a round orbit, from where it can land', async () => {
  const { tick, state } = pair(), flight = flights.meet(state.ships.scout, 'other', state.ships), forecast = await flights.forecast(flight, state.ships)
  const begun = sent(state, 'scout', flight, forecast.reserveQ)
  for (const share of [.3, .6]) {
    const at0 = tick + Math.ceil(forecast.seconds * share) * 60, midway = flights.recover(begun, at(at0))
    const gone = { scout: { ...midway.ships.other, flight: flights.prepare(midway.ships.other, 'landing', 0, at(at0)) }, none: undefined }
    for (const other of Object.values(gone)) {
      const { other: _, ...ships } = midway.ships
      const alone = flights.recover({ ...midway, ships: { ...ships, ...(other && { other }) }, machines: { scout: midway.machines.scout, ...(other && { other: midway.machines.other }) } }, at(at0 + 3 * 3600 * 60))
      const { scout } = alone.ships
      assert.equal(flightStatus(scout.flight), 'orbit')
      assert.deepEqual(alone.machines.scout.machines.power.reservations, [])
      assert.ok(await flights.forecast(flights.prepare(scout, 'landing', 0, at(at0))))
    }
  }
})

/** A Scout that waits beside another one, which lets it dock. */
async function waiting() {
  const { tick, state } = pair(), flight = flights.meet(state.ships.scout, 'other', state.ships), forecast = await flights.forecast(flight, state.ships)
  const arrival = tick + Math.ceil(forecast.seconds + 60) * 60, there = flights.recover(sent(state, 'scout', flight, forecast.reserveQ), at(arrival))
  return { tick: arrival, state: { ...there, ships: { ...there.ships, other: { ...there.ships.other, docking: 'allowed' } }, machineTick: String(arrival) } }
}
const programmed = (state, id, flight) => ({ ...state, ships: { ...state.ships, [id]: { ...state.ships[id], flight } } })
/** Momentum and centre of mass of both ships together. */
const together = ({ scout, other }, key) => scout.flight.motion[key].map((value, axis) =>
  (value * scout.flight.motion.massKg + other.flight.motion[key][axis] * other.flight.motion.massKg) / (scout.flight.motion.massKg + other.flight.motion.massKg))
const off = (a, b) => Math.hypot(...a.map((value, axis) => value - b[axis]))

test('two ships dock port to port, drift as one body through a restart and come apart again', async () => {
  const { tick, state } = await waiting()
  const closed = { ...state.ships, other: { ...state.ships.other, docking: undefined } }
  assert.equal(flights.dock(closed.scout, closed), 'not-allowed')
  assert.throws(() => flights.dock(state.ships.other, state.ships), /waiting place/)
  assert.throws(() => flights.undock(state.ships.scout, state.ships), /not docked/)
  const flight = flights.dock(state.ships.scout, state.ships), forecast = await flights.forecast(flight, state.ships)
  assert.ok(forecast.seconds > 60 && forecast.seconds < 300, `${forecast.seconds}`)

  const begun = programmed(state, 'scout', flight), seconds = Math.ceil(forecast.seconds)
  // The last seconds fly live. Both ships join in one tick, and their common motion goes on.
  const close = flights.recover(begun, at(tick + (seconds - 10) * 60))
  assert.equal(flightStatus(close.ships.scout.flight), 'docking')
  let now = tick + (seconds - 10) * 60, last = { ...close, machineTick: String(now) }, joined = step(last, ++now)
  while (joined.ships.scout.flight.docked === undefined && now < tick + (seconds + 30) * 60) { last = joined; joined = step(last, ++now) }
  const { scout, other } = joined.ships
  assert.deepEqual([scout.flight.docked, other.flight.docked, flightStatus(scout.flight), flightStatus(other.flight)], ['other', 'scout', 'docked', 'docked'])
  assert.deepEqual([scout.flight.program, joined.machines.scout.machines.power.reservations], [undefined, []])
  assert.ok(Math.abs(apart(joined.ships) - 11.3) < 1e-6 && apart(joined.ships, 'velocityMps') === 0)
  assert.ok(off(together(joined.ships, 'velocityMps'), together(last.ships, 'velocityMps')) < .2)
  assert.ok(off(together(joined.ships, 'positionM'), together(last.ships, 'positionM').map((value, axis) => value + together(last.ships, 'velocityMps')[axis] / 60)) < 2e-2)
  assert.deepEqual(other.flight.aft, scout.flight.aft.map(value => -value))

  // Neither can start another flight, and nobody else comes to them.
  assert.equal(flights.prepare(scout, 'landing', 0, at(now)), null)
  assert.throws(() => flights.meet(scout, 'other', joined.ships))
  assert.equal(flights.meet({ ...state.ships.scout, shipId: 'third', flight: { ...other.flight, docked: undefined } }, 'other', joined.ships), 'occupied')

  // A restart from any point ends in the same pair, and the pair stays joined.
  const late = now + 3 * 3600 * 60
  for (const from of [begun, close, joined]) {
    const { ships } = flights.recover(restoreOnline(captureOnline(from)), at(late))
    assert.deepEqual([ships.scout.flight.docked, ships.other.flight.docked, ships.scout.flight.tick, ships.other.flight.tick], ['other', 'scout', String(late), String(late)])
    assert.ok(Math.abs(apart(ships) - 11.3) < 1e-6)
  }

  const [away, freed] = flights.undock(scout, joined.ships)
  const doors = open => ({ ...joined.ships, other: { ...other, door: open ? undefined : 'closed' } })
  assert.throws(() => flights.undock(scout, doors(true)), /doors/)
  const parted = { ...joined, ships: { scout: { ...scout, flight: away }, other: freed } }
  const back = await flights.forecast(away, parted.ships)
  assert.ok(back.thrustQ > 0 && back.seconds < 300)
  const begunAway = sent(parted, 'scout', away, back.reserveQ)
  const live = run(begunAway, now, now + Math.ceil(back.seconds + 10) * 60)
  assert.equal(flightStatus(live.ships.scout.flight), 'holding')
  assert.ok(Math.abs(apart(live.ships) - 50) < .5)
  // It never came closer than the ports.
  let least = Infinity, moving = begunAway
  for (let ticks = 1; ticks <= 600; ticks++) { moving = step(moving, now + ticks); least = Math.min(least, apart(moving.ships)) }
  assert.ok(least > 11.29, `${least}`)
})

test('a ship on its way to the port backs off when its pilot or the other owner changes their mind', async () => {
  const { tick, state } = await waiting(), begun = programmed(state, 'scout', flights.dock(state.ships.scout, state.ships))
  const near = flights.recover(begun, at(tick + 100 * 60))
  assert.equal(flightStatus(near.ships.scout.flight), 'docking')
  const called = programmed(near, 'scout', flights.cancel(near.ships.scout.flight))
  assert.equal(flights.cancel(called.ships.scout.flight), null)
  const refused = { ...near, ships: { ...near.ships, other: { ...near.ships.other, docking: undefined } } }
  for (const start of [called, refused]) {
    const after = flights.recover(start, at(tick + 400 * 60))
    assert.deepEqual([flightStatus(after.ships.scout.flight), after.ships.other.flight.docked], ['holding', undefined])
    assert.ok(Math.abs(apart(after.ships) - 50) < .5)
  }
  // The other ship leaves.
  const left = programmed(near, 'other', flights.prepare(near.ships.other, 'landing', 0, at(tick + 100 * 60)))
  const alone = flights.recover(left, at(tick + 4000 * 60)).ships.scout
  assert.equal(flightStatus(alone.flight), 'orbit')
})

const spinRadPerS = Math.PI / 180
/** The orbiting pair, where `scout` has flown to the station and waits at one of its ports. */
async function atStation() {
  const { tick, state } = pair(), flight = flights.meet(state.ships.scout, station.id, state.ships), forecast = await flights.forecast(flight, state.ships)
  const begun = sent(state, 'scout', flight, forecast.reserveQ), arrival = tick + Math.ceil(forecast.seconds + 60) * 60
  const close = flights.recover(restoreOnline(captureOnline(begun)), at(arrival - 1200))
  return { tick: arrival, begun, forecast, state: run({ ...close, machineTick: String(arrival - 1200) }, arrival - 1200, arrival) }
}
const fromStation = ({ flight: { motion } }) => off(motion.positionM, station.poseAt(motion.epochS).positionM)

test('a ship docks with the turning station, stays there exactly through any restart and leaves with its turn', async () => {
  const { tick, begun, forecast, state } = await atStation()
  assert.equal(flightStatus(state.ships.scout.flight), 'holding')
  assert.ok(Math.abs(fromStation(state.ships.scout) - 50) < .5)
  const usedQ = total(begun) - total(state)
  assert.ok(Math.abs(usedQ / forecast.thrustQ - 1) < .02, `${usedQ / forecast.thrustQ}`)

  const flight = flights.dock(state.ships.scout, state.ships), coming = await flights.forecast(flight, state.ships)
  assert.ok(coming.seconds > 60 && coming.seconds < 400, `${coming.seconds}`)
  const docking = programmed(state, 'scout', flight), near = tick + (Math.ceil(coming.seconds) - 10) * 60
  let now = near, joined = { ...flights.recover(docking, at(near)), machineTick: String(near) }, last = joined
  while (!joined.ships.scout.flight.moored && now < near + 40 * 60) { last = joined; joined = step(last, ++now) }
  const { scout } = joined.ships
  assert.deepEqual(scout.flight.moored, { stationId: station.id, port: flight.program.port })
  assert.deepEqual([flightStatus(scout.flight), scout.flight.program, scout.flight.orbiting, joined.machines.scout.machines.power.reservations], ['docked', undefined, true, []])
  // The latch closes what was left of the gap, and the hull turns with the station.
  assert.ok(Math.abs(fromStation(scout) - 11.95) < 1e-6 && Math.abs(Math.hypot(...scout.flight.spin) - spinRadPerS) < 1e-12)
  assert.ok(off(scout.flight.motion.positionM, last.ships.scout.flight.motion.positionM.map((value, axis) => value + last.ships.scout.flight.motion.velocityMps[axis] / 60)) < .32)

  // Its place only depends on the time, whether Core ran or not.
  const late = now + 7200 * 60 + 7
  const through = [0, 3, 1000].map(more => flights.recover(restoreOnline(captureOnline(run(joined, now, now + more))), at(late)).ships.scout)
  for (const ship of through.slice(1)) assert.deepEqual(ship, through[0])
  assert.deepEqual(run({ ...flights.recover(joined, at(late - 5)), machineTick: String(late - 5) }, late - 5, late).ships.scout, through[0])
  assert.equal(flightStatus(flights.recover(restoreOnline(captureOnline(docking)), at(late)).ships.scout.flight), 'docked')

  // Nothing else starts from the port.
  assert.equal(flights.prepare(scout, 'landing', 0, at(now)), null)
  assert.throws(() => flights.meet(scout, 'other', joined.ships))
  assert.throws(() => flights.steady(scout))
  assert.equal(flights.meet(joined.ships.other, 'scout', joined.ships), 'occupied')
  assert.throws(() => flights.undock({ ...scout, door: undefined }, joined.ships), /door/)

  const [away, freed] = flights.undock(scout, joined.ships), back = await flights.forecast(away, joined.ships)
  assert.equal(freed, undefined)
  // Letting go changes neither place, speed nor turn.
  assert.deepEqual([away.motion, away.spin], [scout.flight.motion, scout.flight.spin])
  const leaving = sent(joined, 'scout', away, back.reserveQ)
  assert.equal(flights.cancel(leaving.ships.scout.flight), null)
  let least = Infinity, moving = leaving
  for (let ticks = 1; ticks <= 900; ticks++) { moving = step(moving, now + ticks); least = Math.min(least, fromStation(moving.ships.scout)) }
  assert.ok(least > 11.94, `${least}`)
  const out = flights.recover(moving, at(now + Math.ceil(back.seconds + 30) * 60)).ships.scout
  assert.deepEqual([flightStatus(out.flight), out.flight.spin], ['holding', undefined])
  assert.ok(Math.abs(fromStation(out) - 50) < .5)
})

test('every port takes one ship from the start of its meeting', async () => {
  const { state: { ships } } = pair(), taken = {}
  for (const { id } of station.ports) {
    const flight = flights.meet(ships.scout, station.id, { ...ships, ...taken })
    assert.equal(flight.program.port, id)
    taken[id] = { ...ships.scout, shipId: id, flight }
  }
  assert.equal(flights.meet(ships.scout, station.id, { ...ships, ...taken }), 'occupied')
  const { east } = taken, port = 'east'
  for (const [flight, free] of [[{ ...east.flight, program: undefined }, true], [{ ...east.flight, program: { kind: 'settling' } }, true],
    [{ ...east.flight, program: undefined, moored: { stationId: station.id, port } }, false], [{ ...east.flight, program: { kind: 'undocking', targetId: station.id, port } }, false]]) {
    const answer = flights.meet(ships.scout, station.id, { ...ships, ...taken, east: { ...east, flight } })
    assert.equal(answer === 'occupied' ? answer : answer.program.port, free ? port : 'occupied')
  }
})

test('a ship that turns freely keeps turning through restarts until its thrusters stop it', async () => {
  const { tick, state } = pair(), spin = [.01, .004, -.02]
  const turning = programmed(state, 'scout', { ...state.ships.scout.flight, aft: [1, 0, 0], heading: [0, 1, 0], spin }), { scout } = turning.ships
  assert.equal(flightStatus(scout.flight), 'orbit')
  // Another ship may come, but it cannot dock.
  assert.throws(() => flights.meet(scout, 'other', turning.ships))
  assert.equal(flights.prepare(scout, 'landing', 0, at(tick)), null)
  const beside = { ...turning.ships.other, flight: { ...turning.ships.other.flight, motion: { ...scout.flight.motion,
    positionM: scout.flight.motion.positionM.map((value, axis) => value + (axis === 2 ? 50 : 0)) }, aft: [1, 0, 0], program: { kind: 'meeting', targetId: 'scout', stage: 'hold' } } }
  assert.equal(flights.dock(beside, { scout: { ...scout, docking: 'allowed' }, other: beside }), 'turning')

  const live = run({ ...turning, machineTick: String(tick) }, tick, tick + 600).ships.scout.flight
  const again = flights.recover(restoreOnline(captureOnline(turning)), at(tick + 600)).ships.scout.flight
  for (const key of ['heading', 'aft', 'spin']) assert.ok(off(live[key], again[key]) < 1e-4, key)
  assert.ok(off(live.heading, scout.flight.heading) > .1)

  const flight = flights.steady(scout), forecast = await flights.forecast(flight, turning.ships)
  assert.ok(forecast.seconds < 60 && forecast.thrustQ > 0 && forecast.reserveQ < 1e6 * 60, `${forecast.seconds} ${forecast.reserveQ}`)
  const stopping = sent(turning, 'scout', flight, forecast.reserveQ)
  assert.equal(flightStatus(stopping.ships.scout.flight), 'steadying')
  const steady = flights.recover(stopping, at(tick + Math.ceil(forecast.seconds + 5) * 60))
  assert.deepEqual([steady.ships.scout.flight.spin, steady.ships.scout.flight.program, steady.machines.scout.machines.power.reservations], [undefined, undefined, []])
  assert.ok(flights.prepare(steady.ships.scout, 'landing', 0, at(tick)))
  assert.throws(() => flights.steady(steady.ships.scout))
  // Called off, it turns on. Without energy it does, too.
  const called = flights.cancel(flights.recover(stopping, at(tick + 60)).ships.scout.flight)
  assert.ok(called.spin && called.orbiting && !called.program)
  const broke = sent(turning, 'scout', flight, 600), unpaid = flights.recover(broke, at(tick + 3600)).ships.scout.flight
  assert.ok(unpaid.program === undefined && Math.hypot(...unpaid.spin) > .02)
})

const facing = { kind: 'orient', frame: { kind: 'orbit' }, direction: [1, 0, 0] }
const burning = (mode, percent, seconds) => ({ kind: 'burn', mode, percent, ticksLeft: seconds * 60 })
/** How the last free program of a ship ended. */
const ended = ({ autopilot }) => autopilot && { kind: autopilot.outcomes.at(-1).program.kind, why: autopilot.outcomes.at(-1).why }
/** Start a free program with exactly what its forecast sets aside. */
async function freed(state, program, goodsKg = 0) {
  const ready = await flights.free(state.ships.scout, program, goodsKg, { ships: state.ships, known: [...Object.keys(state.ships).filter(id => id !== 'scout'), station.id], id: 'program' })
  assert.ok(ready.forecast, JSON.stringify(ready))
  const { flight, forecast: { reserveQ } } = ready
  return { ...ready, state: { ...reserveQ ? sent(state, 'scout', flight, reserveQ) : programmed(state, 'scout', flight), thrust: {} } }
}
const live = (state, from, ticks) => run({ ...state, machineTick: String(from) }, from, from + ticks)

test('a ship in orbit turns, burns and coasts on the live clock for exactly the energy that it uses', async () => {
  const { tick, state } = pair()
  let now = tick, world = { ...state, ships: { scout: state.ships.scout } }
  for (const program of [facing, burning('ahead', 10, 10), burning('reverse', 5, 10), { kind: 'coast', ticksLeft: 600 }]) {
    const { state: begun, forecast } = await freed(world, program, 5000), ticks = Math.round(forecast.seconds * 60)
    assert.equal(begun.ships.scout.flight.motion.massKg, 105_000)
    const flown = live(begun, now, ticks), { flight } = flown.ships.scout
    assert.deepEqual([flight.program, flight.run, flight.spin, ended(flown.ships.scout)], [undefined, undefined, undefined, { kind: program.kind, why: 'done' }])
    assert.deepEqual(flown.machines.scout.machines.power.reservations, [])
    // Ship systems draw 5 kW from the free charge.
    assert.equal(total(begun) - total(flown) - ticks * 5000, flown.thrust.scout?.quanta ?? 0)
    assert.ok(Math.abs((flown.thrust.scout?.quanta ?? 0) - forecast.thrustQ) <= forecast.thrustQ * .01 + 60)
    assert.ok(off(flight.motion.velocityMps, forecast.flight.motion.velocityMps) < .05 && off(flight.motion.positionM, forecast.flight.motion.positionM) < 5)
    // A restart in the middle changes nothing, and catching up in long steps comes to the same place.
    const half = Math.floor(ticks / 2), restored = restoreOnline(captureOnline(live(begun, now, half)))
    assert.deepEqual(live(restored, now + half, ticks - half).ships, flown.ships)
    const late = flights.recover(begun, at(now + ticks + 60)).ships.scout, caught = late.flight, onward = step(flown, now + ticks + 1)
    assert.deepEqual(ended(late), ended(flown.ships.scout))
    assert.ok(off(caught.motion.velocityMps, live(flown, now + ticks, 60).ships.scout.flight.motion.velocityMps) < .05)
    assert.equal(onward.ships.scout.flight.program, undefined)
    now += ticks
    world = flown
  }
  assert.equal(flightStatus(world.ships.scout.flight), 'drifting')
})

test('a free program stops at the limits, without energy and when called off, and the ship keeps its motion', async () => {
  const { tick, state } = pair(), { flight } = state.ships.scout
  const { state: turned, forecast } = await freed(state, facing), then = tick + Math.round(forecast.seconds * 60)
  const ready = flights.recover(turned, at(then))
  // Full thrust for an hour would leave the limits, so it ends there.
  const { state: long, forecast: far } = await freed(ready, burning('ahead', 100, 3600))
  assert.deepEqual([far.ended, far.seconds < 120], ['limits', true])
  const outside = flights.recover(long, at(then + 300 * 60)).ships.scout, stopped = outside.flight
  assert.deepEqual([ended(outside), flightStatus(stopped)], [{ kind: 'burn', why: 'limits' }, 'drifting'])
  // No landing starts from there, but other programs do.
  assert.equal(flights.prepare({ ...ready.ships.scout, flight: stopped }, 'landing', 0, at(then)), null)
  assert.equal(typeof await flights.free({ ...ready.ships.scout, flight: stopped }, facing, 0), 'object')

  const burn = burning('ahead', 20, 30), { flight: starting } = await freed(ready, burn)
  const before = live(sent(ready, 'scout', starting, 4e6 * 60 * 1.5), then, 600)
  const broke = before.ships.scout.flight
  assert.deepEqual([ended(before.ships.scout), broke.program, before.machines.scout.machines.power.reservations], [{ kind: 'burn', why: 'unfunded' }, undefined, []])
  assert.equal(before.thrust.scout.quanta, 4e6 * 90)
  assert.ok(off(broke.motion.velocityMps, starting.motion.velocityMps) > 40)

  const going = live((await freed(ready, burn)).state, then, 60).ships.scout.flight, called = flights.cancel(going), after = flights.stopped({ shipId: 'scout', flight: going }, called)
  assert.deepEqual([after.flight.motion, after.flight.program, ended(after)], [going.motion, undefined, { kind: 'burn', why: 'cancelled' }])
  // Called off while it turns, the hull turns on until another program stops it.
  const swinging = live(turned, tick, 120).ships.scout.flight, loose = flights.cancel(swinging)
  assert.ok(Math.hypot(...loose.spin) > .001 && loose.orbiting)
  const { state: calm, forecast: rest } = await freed(programmed(state, 'scout', loose), { kind: 'coast', ticksLeft: 60 })
  const quiet = flights.recover(calm, at(tick + 120 + Math.ceil(rest.seconds * 60) + 60)).ships.scout
  assert.deepEqual([quiet.flight.spin, ended(quiet)], [undefined, { kind: 'coast', why: 'done' }])
})

test('a free program only starts from a free orbit inside the limits', async () => {
  const { tick, state } = pair(), { scout } = state.ships, { flight } = scout
  const refused = async (change, units) => flights.free({ ...scout, flight: change && { ...flight, ...change }, units }, facing, 0)
  assert.equal(await refused(undefined), 'busy')
  for (const change of [{ program: { kind: 'landing' } }, { down: { speedMps: 3 } }, { docked: 'other' }, { moored: { stationId: station.id, port: 'east' } }]) {
    assert.equal(await refused(change), 'busy')
  }
  assert.equal(await refused({}, [{ id: 'unit' }]), 'busy')
  const slower = share => ({ motion: { ...flight.motion, velocityMps: flight.motion.velocityMps.map(value => value * share) } })
  assert.equal(await refused(slower(.95)), 'outside-limits')
  assert.equal(await refused(slower(1.4)), 'outside-limits')
  assert.equal(flights.prepare({ ...scout, flight: (await freed(state, facing)).flight }, 'landing', 0, at(tick)), null)
})

/** The ships of `pair`, with `scout` some km behind another ship or the station, and a little off its speed. */
function chasing(id = 'other') {
  const { tick, state } = pair(), { scout, other } = state.ships
  const { positionM, velocityMps } = id === 'other' ? other.flight.motion : station.poseAt(scout.flight.motion.epochS), speed = Math.hypot(...velocityMps)
  const motion = { ...scout.flight.motion, positionM: positionM.map((value, axis) => value - velocityMps[axis] / speed * 5000), velocityMps: velocityMps.map((value, axis) => value + [6, -8, 3][axis]) }
  return { tick, state: { ...state, ships: { ...state.ships, scout: { ...scout, flight: { ...scout.flight, motion } } } } }
}

test('a ship matches the motion of another one or of the station, for the forecast energy and also through a restart', async () => {
  const towards = targetId => ({ kind: 'velocity', frame: { kind: 'target', targetId }, velocityMps: [0, 0, 0] })
  for (const id of ['other', station.id]) {
    const { tick, state } = chasing(id)
    const { state: begun, forecast } = await freed(state, towards(id)), ticks = Math.round(forecast.seconds * 60)
    const flown = live(begun, tick, ticks + 60), { flight } = flown.ships.scout
    assert.deepEqual([ended(flown.ships.scout), flight.program], [{ kind: 'velocity', why: 'done' }, undefined])
    assert.ok(Math.abs(total(begun) - total(flown) - (ticks + 60) * 5000 - forecast.thrustQ) < forecast.thrustQ * .01 + 60)
    // Between the two only gravity still changes the speed that was matched.
    const there = id === 'other' ? flown.ships.other.flight.motion : station.poseAt(flight.motion.epochS)
    assert.ok(off(flight.motion.velocityMps, there.velocityMps) < 12, `${off(flight.motion.velocityMps, there.velocityMps)}`)
    // The order of the ships never matters.
    const { scout, other } = begun.ships
    assert.deepEqual(live({ ...begun, ships: { other, scout } }, tick, 600).ships.scout, live(begun, tick, 600).ships.scout)
    const half = restoreOnline(captureOnline(live(begun, tick, Math.floor(ticks / 2)))), late = flights.recover(half, at(tick + ticks + 60)).ships.scout, caught = late.flight
    assert.deepEqual(ended(late), ended(flown.ships.scout))
    assert.ok(off(caught.motion.velocityMps, flight.motion.velocityMps) < .5)
  }
})

test('a program ends when its target is gone or flies on its own, and other ships in the way refuse it', async () => {
  const { tick, state } = chasing(), chase = { kind: 'velocity', frame: { kind: 'target', targetId: 'other' }, velocityMps: [-5, 3, 0] }
  const begun = live((await freed(state, chase)).state, tick, 60), { other, ...alone } = begun.ships, now = tick + 60
  const powered = { ...other, flight: { ...other.flight, program: { kind: 'burn', mode: 'ahead', percent: 1, ticksLeft: 600 } } }
  for (const ships of [alone, { ...alone, other: { ...other, flight: { ...other.flight, down: { speedMps: 1 } } } }, { ...alone, other: powered }]) {
    const { scout } = live({ ...begun, ships }, now, 1).ships
    assert.deepEqual([ended(scout), scout.flight.program], [{ kind: 'velocity', why: 'target-lost' }, undefined])
  }
  // One that only coasts is still a target.
  const calm = live({ ...begun, ships: { ...alone, other: { ...other, flight: { ...other.flight, program: { kind: 'coast', ticksLeft: 600 } } } } }, now, 1)
  assert.equal(calm.ships.scout.flight.program?.kind, 'velocity')

  const { scout } = state.ships, plan = (ships, known, program = chase) => flights.free(scout, program, 0, { ships, known })
  assert.equal(await plan(state.ships, []), 'no-target')
  assert.equal(await plan({ scout }, ['other']), 'no-target')
  assert.equal(await plan({ ...state.ships, other: powered }, ['other']), 'no-target')
  const { flight } = scout, unit = flight.motion.velocityMps.map(value => value / Math.hypot(...flight.motion.velocityMps))
  const ahead = { ...state.ships, other: { ...other, flight: { ...flight, motion: { ...flight.motion, positionM: flight.motion.positionM.map((value, axis) => value + unit[axis] * 3000) } } } }
  const faster = { kind: 'velocity', frame: { kind: 'orbit' }, velocityMps: [100, 0, 0] }
  assert.deepEqual(await plan(ahead, ['other'], faster), { inTheWay: 'other' })
  // What the scanner does not show cannot warn anyone.
  assert.ok((await plan(ahead, [], faster)).forecast)
})

test('a ship leaves its orbit, comes back by itself and lands', async () => {
  const { tick, state } = pair(), only = { ...state, ships: { scout: state.ships.scout } }
  const { state: away, forecast } = await freed(only, { kind: 'velocity', frame: { kind: 'orbit' }, velocityMps: [300, 50, 0] }), out = tick + Math.round(forecast.seconds * 60)
  const drifted = live(away, tick, out - tick)
  assert.equal(flightStatus(drifted.ships.scout.flight), 'drifting')
  assert.equal(flights.prepare(drifted.ships.scout, 'landing', 0, at(out)), null)
  // Without the energy it stops on its way and stays in a safe orbit.
  const { flight: back, forecast: way } = await flights.free(drifted.ships.scout, { kind: 'capture', stage: 'transfer' }, 0)
  const poor = flights.recover(sent(drifted, 'scout', back, Math.floor(way.thrustQ / 2)), at(out + 7200 * 60)).ships.scout
  assert.deepEqual([ended(poor), flightStatus(poor.flight)], [{ kind: 'capture', why: 'unfunded' }, 'drifting'])
  assert.equal(typeof await flights.free(poor, facing, 0), 'object')

  const home = out + Math.ceil(way.seconds) * 60 + 60, round = flights.recover(sent(drifted, 'scout', back, way.reserveQ), at(home)), { flight } = round.ships.scout
  assert.deepEqual([ended(round.ships.scout), flightStatus(flight)], [{ kind: 'capture', why: 'done' }, 'orbit'])
  assert.ok(await flights.forecast(flights.prepare(round.ships.scout, 'landing', 0, at(home))))
})

test('a forecast of a queued program starts where the programs before it end', async () => {
  const { tick, state } = pair(), only = { ...state, ships: { scout: state.ships.scout } }, faster = { kind: 'velocity', frame: { kind: 'orbit' }, velocityMps: [100, 0, 0] }
  const begun = (await freed(only, facing)).state, now = tick + 60, turning = live(begun, tick, 60).ships.scout
  const later = String(tick + 1800 * 60), queued = { ...turning, autopilot: { revision: 1, entries: [{ id: 'one', runId: 'me', program: faster, startTick: later }], outcomes: [] } }
  assert.equal(await flights.free(queued, facing, 0), 'busy')
  const next = await flights.free(queued, { kind: 'capture', stage: 'transfer' }, 0, { when: 'next' })
  // The same programs one after the other.
  const { flight: first } = flights.recover({ ...begun, ships: { scout: turning } }, at(Number(later))).ships.scout, second = await flights.free({ ...queued, flight: first }, faster, 0)
  assert.ok(Math.abs(next.queuedQ / second.forecast.thrustQ - 1) < .001)
  assert.ok(Math.abs(Number(next.flight.tick) - Number(later) - second.forecast.seconds * 60) < 60)
  assert.ok(off(next.flight.motion.positionM, second.forecast.flight.motion.positionM) < 500)
  const waited = await flights.free(queued, facing, 0, { when: String(tick + 7 * 86_400 * 60) })
  assert.ok(waited.forecast && Number(waited.flight.tick) === tick + 7 * 86_400 * 60 && now < waited.flight.motion.epochS * 60)
  // Nobody can tell what follows a program that will not end as planned.
  const doomed = { ...queued, autopilot: { ...queued.autopilot, entries: [{ id: 'one', runId: 'me', program: { kind: 'velocity', frame: { kind: 'planet' }, velocityMps: [0, 0, 0] } }] } }
  assert.equal(await flights.free(doomed, facing, 0, { when: 'next' }), 'queue-unreachable')
})
