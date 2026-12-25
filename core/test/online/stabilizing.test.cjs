const assert = require('node:assert/strict')
const { before, test } = require('node:test')
const { decode, number } = require('../../dist/crafting/exact')
const { freshGearBench } = require('../../dist/crafting/gear-bench')
const { freshFabricator } = require('../../dist/crafting/scoutFabricator')
const { linkedShips, openStabilizing, reachesMount } = require('../../dist/online/stabilizing')
const { captureOnline, emptyWorld, restoreOnline } = require('../../dist/online/region-state')
const { emptyCoreFuelQueue } = require('../../dist/power/coreFuelQueue')
const { SCOUT_FUEL_CATALOG_VERSION } = require('../../dist/power/scoutFuelCatalog')
const { freshScoutModules } = require('../../dist/ship/scout-modules')
const { spinOn } = require('../../dist/flight/spin')
const { openStarterCatalog } = require('../../dist/world/catalog')

const fence = 3, first = 1000, capacityQ = 60e9 * 60, degree = Math.PI / 180
let stabilizing, regionId
before(async () => {
  const { world, station } = await openStarterCatalog()
  regionId = world.starter.regionId
  stabilizing = openStabilizing(station)
})

const unit = (id, mount = 'bow-port', originId = 'helper', remaining = '1000/1') => ({ id: 'gear:0:' + id, mount, originId, remaining })
const machines = (shipId, freeQ = 45e9 * 60) => ({ shipId, since: null, machines: { power: { version: 1, revision: 0, capacityQ, safetyTargetQ: 0, freeQ, safetyQ: 0, reservations: [] },
  fuel: { catalogVersion: SCOUT_FUEL_CATALOG_VERSION, maxWatts: 20e6, converted: {}, queue: [...emptyCoreFuelQueue()] },
  systemsWatts: 5000, fabricator: freshFabricator(), bench: freshGearBench(), modules: freshScoutModules() } })
const flight = (x, values) => ({ tick: String(first), orbiting: true, heading: [0, 0, 1], aft: [0, 1, 0], ...values,
  motion: { positionM: [x, 7e6, 0], velocityMps: [0, 0, 0], massKg: 100_000 } })
/** One Scout waits 50 m beside another, which turns by a degree each second and carries one unit. */
function beside({ hull = {}, origin = {}, freeQ, spin = [0, 0, degree] } = {}) {
  const frame = { version: 1, kind: 'planet-fixed', regionId, supportId: 'planet', position: [0, 0, 0] }
  return { ...emptyWorld, machineTick: String(first), ships: {
    helper: { shipId: 'helper', frame, door: 'closed', flight: flight(50, { program: { kind: 'meeting', targetId: 'turning', stage: 'hold' } }), ...origin },
    turning: { shipId: 'turning', frame, door: 'closed', flight: flight(0, { spin }), stabilizers: 'allowed', units: [unit('a')], ...hull } },
  machines: { helper: machines('helper', freeQ), turning: machines('turning') },
  avatars: { me: { actorId: 'me', runId: 'run', connectionId: 'c', fence, status: 'in-world', ownedShipId: 'helper', seated: true,
    frame: { version: 1, kind: 'ship-local', regionId, supportId: 'helper', position: [0, 0, 0] } } } }
}
/** What flights do on a tick to a ship that turns freely. */
function drift(state) {
  const ships = Object.fromEntries(Object.entries(state.ships).map(([id, ship]) => {
    const { heading, aft, spin, motion: { massKg } } = ship.flight, moved = { ...ship.flight, tick: String(BigInt(ship.flight.tick) + 1n) }
    return [id, { ...ship, flight: spin ? { ...moved, ...spinOn({ heading, aft, spin }, massKg, 1 / 60) } : moved }]
  }))
  return { ...state, ships }
}
const step = (state, pending = false) => stabilizing.step(state, drift(state), String(BigInt(state.ships.turning.flight.tick) + 1n), pending)
function run(state, ticks) {
  for (let index = 0; index < ticks && state.ships.helper.stabilizing; index++) state = step(state)
  return state
}
const act = (state, action) => stabilizing.act(state, fence, { connectionId: 'c', action, targetId: 'helper:cockpit' })
const started = (state, program = 'stop') => { const next = act(state, 'stabilizers-' + program); assert.ok(next, program); return next }
const turn = ({ ships: { turning } }) => Math.hypot(...turning.flight.spin ?? [0]) / degree
const charge = ({ machines: { helper } }) => helper.machines.power.freeQ
const life = ({ ships: { turning } }) => turning.units.map(({ remaining }) => number(decode(remaining)))

test('units stop a turn with energy of the ship that sent them, and wear by exactly what they used', () => {
  const start = started(beside()), end = run(start, 3600)
  assert.equal(end.ships.helper.stabilizing, undefined)
  assert.equal(end.ships.turning.flight.spin, undefined)
  const usedJ = (charge(start) - charge(end)) / 60
  assert.ok(usedJ > 1000 && usedJ < 40_000, String(usedJ))
  assert.ok(Math.abs((1000 - life(end)[0]) - usedJ / 2000) < 1e-9)
  // The other ship pays nothing, and nothing pushes it away.
  assert.equal(end.machines.turning, start.machines.turning)
  assert.deepEqual(end.ships.turning.flight.motion, start.ships.turning.flight.motion)
})

test('a program goes on from a checkpoint exactly', () => {
  const start = started(beside({ hull: { units: [unit('a'), unit('b', 'aft-starboard')] } })), half = run(start, 20)
  assert.deepEqual(run(restoreOnline(captureOnline(half)), 20).ships, run(start, 40).ships)
})

test('a ship that was aligned also comes to rest, and one that is kept in place stays under control', () => {
  const like = { heading: [Math.sin(.3), 0, Math.cos(.3)], aft: [0, 1, 0] }
  const origin = { flight: flight(50, { program: { kind: 'meeting', targetId: 'turning', stage: 'hold' }, ...like }) }
  const four = ['bow-port', 'bow-starboard', 'aft-port', 'aft-starboard'].map((mount, index) => unit('u' + index, mount))
  const aligned = run(started(beside({ origin, hull: { units: four } }), 'align'), 60_000)
  assert.deepEqual([aligned.ships.helper.stabilizing, aligned.ships.turning.flight.spin], [undefined, undefined])
  assert.ok(Math.hypot(...aligned.ships.turning.flight.heading.map((value, axis) => value - like.heading[axis])) < .003)
  const kept = run(started(aligned, 'maintain'), 600)
  assert.equal(kept.ships.helper.stabilizing.program, 'maintain')
  assert.equal(act(kept, 'stabilizers-idle').ships.helper.stabilizing, undefined)
})

test('units stop at once without consent, a ship beside, energy, wear or reach', () => {
  const start = run(started(beside()), 5), change = (id, values) => ({ ...start, ships: { ...start.ships, [id]: { ...start.ships[id], ...values } } })
  const flightOf = (id, values) => change(id, { flight: { ...start.ships[id].flight, ...values } })
  const moved = { ...start.ships.helper.flight.motion, positionM: [80, 7e6, 0] }
  for (const [name, ended] of Object.entries({
    consent: change('turning', { stabilizers: undefined }), left: flightOf('helper', { program: undefined }), flies: flightOf('turning', { program: { kind: 'landing' } }),
    'worn out': change('turning', { units: [unit('a', 'bow-port', 'helper', '0/1')] }), 'of another ship': change('turning', { units: [unit('a', 'bow-port', 'third')] }),
    far: flightOf('helper', { motion: moved }), gone: { ...start, ships: { helper: start.ships.helper, turning: { ...start.ships.turning, flight: undefined } } },
  })) {
    const drifted = name === 'gone' ? { ...ended, ships: { ...ended.ships, helper: drift(start).ships.helper } } : drift(ended)
    const next = stabilizing.step(ended, drifted, String(first + 6), false)
    assert.equal(next.ships.helper.stabilizing, undefined, name)
    assert.equal(charge(next), charge(start), name)
    assert.deepEqual(next.ships.turning.flight, drifted.ships.turning.flight, name)
  }
  const broke = started(beside({ freeQ: 0 })), after = step(broke)
  assert.deepEqual([after.ships.helper.stabilizing, charge(after)], [undefined, 0])
  assert.equal(after.ships.turning.flight.spin[2], degree)
})

test('units rest while an outcome waits, and while the hull catches up', () => {
  const start = started(beside()), waiting = step(start, true)
  assert.deepEqual([waiting.ships, charge(waiting)], [drift(start).ships, charge(start)])
  const late = drift(drift(start))
  assert.equal(charge(stabilizing.step(start, late, String(first + 2), false)), charge(start))
  assert.ok(charge(step(waiting)) < charge(start))
})

test('an outcome of either ship holds both while units of one are on the other, also after their work ended', () => {
  const ids = (state, shipId) => linkedShips(state.ships, shipId).map(ship => ship.shipId)
  const ended = run(started(beside()), 3600)
  assert.equal(ended.ships.helper.stabilizing, undefined)
  for (const state of [started(beside()), ended]) assert.deepEqual([ids(state, 'helper'), ids(state, 'turning')], [['turning'], ['helper']])
  const none = beside({ hull: { units: [] } })
  assert.deepEqual([ids(none, 'helper'), ids(none, 'turning'), ids(none, 'gone')], [[], [], []])
})

test('only the seated owner runs units, on the ship beside, that nobody else runs', () => {
  const state = beside(), avatar = values => ({ ...state, avatars: { me: { ...state.avatars.me, ...values } } })
  for (const refused of [avatar({ seated: false }), avatar({ grace: { untilTick: '9' } }), avatar({ ownedShipId: undefined }), beside({ hull: { stabilizers: undefined } }),
    beside({ hull: { units: [] } }), beside({ hull: { units: [unit('a', 'bow-port', 'turning')] } }), beside({ hull: { flight: flight(0, { moored: { stationId: 's', port: 'east' } }) } }),
    beside({ origin: { flight: flight(50, { program: { kind: 'meeting', targetId: 'turning', stage: 'hold', port: 'east' } }) } })]) {
    assert.equal(act(refused, 'stabilizers-stop'), null)
  }
  const third = { ...state.ships.helper, shipId: 'third', stabilizing: { hullId: 'turning', program: 'maintain' } }
  assert.equal(act({ ...state, ships: { ...state.ships, third } }, 'stabilizers-stop'), null)
  assert.equal(stabilizing.act(state, fence, { connectionId: 'c', action: 'stabilizers-stop', targetId: 'turning:cockpit' }), null)
  const allowed = act(state, 'allow-stabilizers')
  assert.equal(allowed.ships.helper.stabilizers, 'allowed')
  assert.ok(!('stabilizers' in act(allowed, 'refuse-stabilizers').ships.helper))
  assert.ok(reachesMount(state.ships.helper, state.ships.turning, 'bow-port'))
})
