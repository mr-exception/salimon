const assert = require('node:assert/strict')
const { test } = require('node:test')
const { freshGearBench } = require('../../dist/crafting/gear-bench')
const { freshFabricator } = require('../../dist/crafting/scoutFabricator')
const { openOrbitalWrecks } = require('../../dist/online/orbital-wrecks')
const { emptyCoreFuelQueue, encodeCoreFuelQueue } = require('../../dist/power/coreFuelQueue')
const { PLAYTEST_FUEL_CATALOG_VERSION } = require('../../dist/power/scoutFuelCatalog')
const { freshScoutModules } = require('../../dist/ship/scout-modules')
const { applyChange, captureOnline, emptyWorld, hullsOf, lifecycleScope, restoreOnline, stepMachines, stepOnline } = require('../../dist/online/region-state')
const { ORBITAL_WRECK } = require('../../dist/wrecks/orbital-wreck')

const frame = { version: 1, kind: 'planet-fixed', regionId: 'zone', supportId: 'planet', position: [1, 2, 3] }
const avatar = { runId: 'run', accountId: 'account', actorId: 'actor', sessionId: 'session', connectionId: 'socket',
  presenceRevision: 0, fence: 3, frame }
const world = value => ({ ...emptyWorld, avatars: { run: { ...avatar, ...value } } })
const tick = value => ({ regionId: 'zone', tick: String(value), fence: 3 })
const command = value => ({ sequence: '1', entities: [lifecycleScope], command: value })
const maxWatts = 10_000
/** A Scout's machines with waiting fuel and room for its energy. */
const ship = (fuel = {}, since = null) => ({ shipId: 'scout', since, machines: {
  power: { version: 1, revision: 0, capacityQ: 60_000_000, safetyTargetQ: 0, freeQ: 0, safetyQ: 0, reservations: [] },
  fuel: { catalogVersion: PLAYTEST_FUEL_CATALOG_VERSION, maxWatts, converted: {},
    queue: encodeCoreFuelQueue([...Object.keys(fuel).map(itemId => ({ itemId, generatedJ60: 0n })), ...emptyCoreFuelQueue()].slice(0, 5)) },
  systemsWatts: 0, fabricator: freshFabricator(), bench: freshGearBench(), modules: freshScoutModules() } })
const kinds = step => step.effects.map(effect => effect.payload.request.kind)

test('lifecycle requests settle one at a time in admission order, with due expiry first', () => {
  const lost = command({ kind: 'lost', connectionId: 'socket' })
  const intent = command({ kind: 'intent', token: 'a', accountId: 'account', intent: { kind: 'leave' } })
  const held = stepOnline(world(), tick(1), [intent, lost], new Set([lifecycleScope]))
  assert.deepEqual(held.effects, [])
  const first = stepOnline(held.state, tick(2), [], new Set())
  assert.deepEqual(kinds(first), ['intent'])
  assert.deepEqual(kinds(stepOnline(first.state, tick(3), [], new Set())), ['disconnect'])

  const waiting = world({ grace: { expiresAtTick: '10' } })
  assert.deepEqual(kinds(stepOnline(waiting, tick(9), [lost], new Set())), [])
  const due = stepOnline(waiting, tick(10), [intent], new Set())
  assert.deepEqual(kinds(due), ['expire'])
  assert.equal(due.state.queue.length, 1)
})

test('an outage or a new owner withdraws an avatar without starting or expiring grace', () => {
  const outage = stepOnline(world(), tick(1), [command({ kind: 'outage', connectionId: 'socket' })], new Set())
  assert.deepEqual(outage.effects, [])
  assert.notEqual(outage.state.avatars.run.fence, 3)
  assert.deepEqual(kinds(stepOnline(outage.state, tick(2), [command({ kind: 'lost', connectionId: 'socket' })], new Set())), [])
  assert.deepEqual(kinds(stepOnline(world({ fence: 2, grace: { expiresAtTick: '10' } }), tick(99), [], new Set())), [])
  assert.deepEqual(kinds(stepOnline(world(), tick(1), [command({ kind: 'lost', connectionId: 'older' })], new Set())), [])
})

test('the region codec round-trips physical state and refuses unknown versions', () => {
  const state = { ...world({ grace: { expiresAtTick: '10' } }), ships: { scout: { shipId: 'scout', frame } },
    machines: { scout: ship({ mineral: 1 }, { fence: 3, tick: '4' }) } }
  const chunks = captureOnline(state)
  assert.deepEqual(restoreOnline(chunks), state)
  const payload = Buffer.from(JSON.stringify({ version: 2, entries: [] })).toString('base64')
  assert.throws(() => restoreOnline(chunks.map(chunk => ({ ...chunk, payload }))), /Unsupported/)
})

test('everyone who may use a container sees it change, and containers of one ship share a revision', () => {
  const store = (shipId, containerId, revision, items = {}) => ({ shipId, containerId, revision, inventory: { items } })
  const shared = [store('scout', 'hold', 1), store('scout', 'locker', 1), store('other', 'hold-2', 5)]
  let state = ['a', 'b'].reduce((next, runId) => applyChange(next, { access: { runId, storage: shared } }), emptyWorld)
  const stored = store('scout', 'hold', 2, { mineral: 1 })
  state = applyChange(state, { stored: [stored] })
  for (const runId of ['a', 'b']) assert.deepEqual(state.storage[runId], [stored, store('scout', 'locker', 2), shared[2]])
  assert.deepEqual(Object.keys(applyChange(state, { removed: ['a'] }).storage), ['b'])
})

test('an outcome places and renames a marker, which no destroyed ship takes along', () => {
  const marker = { markerId: 'marker:here', revision: 0, runId: 'a', name: 'Camp', frame }
  const placed = applyChange(emptyWorld, { marker })
  const renamed = applyChange(placed, { marker: { ...marker, revision: 1, name: 'Base' }, destroyed: ['scout'] })
  assert.deepEqual([placed.markers['marker:here'].name, renamed.markers['marker:here'].name], ['Camp', 'Base'])
  assert.deepEqual(applyChange(renamed, {}).markers, renamed.markers)
})

test('an outcome fills, changes and empties public loot, and a destroyed ship takes along what lay aboard', () => {
  const container = (lootId, frame, revision = 0, grams = 1000) => ({ lootId, revision, frame, contents: { items: {}, equipment: [], grams } })
  const aboard = { ...frame, kind: 'ship-local', supportId: 'scout' }
  const state = applyChange(emptyWorld, { loot: [container('ground', frame), container('hold', aboard)] })
  assert.deepEqual(Object.keys(state.loot), ['ground', 'hold'])
  assert.equal(applyChange(state, { loot: [container('hold', aboard, 1, 500)] }).loot.hold.contents.grams, 500)
  assert.deepEqual(Object.keys(applyChange(state, { loot: [container('ground', frame, 1, 0)] }).loot), ['hold'])
  assert.deepEqual(Object.keys(applyChange(state, { destroyed: ['scout'] }).loot), ['ground'])
})

test('ship machines run every live tick, catch up after an outcome settles and earn nothing for downtime', () => {
  const idle = { ...emptyWorld, machines: { scout: ship() } }
  assert.equal(stepMachines(idle, '7').machines, idle.machines)
  const charge = ({ machines }) => machines.scout.machines.power.freeQ
  let state = { ...idle, machines: { scout: ship({ mineral: 1 }) } }
  for (let at = 1; at <= 10; at++) state = stepMachines(state, String(at))
  assert.equal(charge(state), 10 * maxWatts)
  assert.deepEqual(stepOnline(state, tick(10), [command({ kind: 'intent', token: 'a', intent: { kind: 'eat' } })], new Set()).effects[0].payload.machines, state.machines)

  // The outcome was decided from tick 7 and applied after tick 10, so it runs three more ticks.
  const change = JSON.parse(JSON.stringify({ machines: [ship({ mineral: 1 }, { fence: 3, tick: '7' })] }))
  assert.equal(charge(applyChange(state, change)), 3 * maxWatts)
  assert.equal(charge(applyChange(restoreOnline(captureOnline(state)), change)), 0)
})

test('the locker waits for its mount to be clear, also of someone whose connection is away', () => {
  const inside = (x, extra) => ({ ...avatar, ...extra, frame: { ...frame, kind: 'ship-local', supportId: 'scout', position: [x, 0, -1.5] } })
  const live = ship(), almost = { ...live, machines: { ...live.machines, locker: { items: { mineral: 2, biomass: 1 }, completedTicks: 299 } } }
  const ticks = person => stepMachines({ ...emptyWorld, avatars: { run: person }, machines: { scout: almost } }, '1').machines.scout.machines.locker.completedTicks
  for (const [person, expected] of [[inside(-1.5), 299], [inside(-1.5, { fence: 1 }), 299], [inside(-1.42), 300],
    [{ ...inside(-1.5), frame: { ...inside(-1.5).frame, supportId: 'other' } }, 300], [avatar, 300]]) assert.equal(ticks(person), expected, JSON.stringify(person.frame))
})

test('a new container of a ship reaches everyone who may use its storage', () => {
  const store = (shipId, containerId, revision) => ({ shipId, containerId, revision, inventory: { items: {} } })
  const entered = applyChange(applyChange(emptyWorld, { access: { runId: 'a', storage: [store('scout', 'hold', 1)] } }), { access: { runId: 'b', storage: [store('other', 'hold-2', 5)] } })
  const opened = { a: [store('scout', 'hold', 2), store('scout', 'locker', 2)], b: [store('other', 'hold-2', 5)] }
  for (const stored of [opened.a, [opened.a[1]]]) assert.deepEqual(applyChange(entered, { stored }).storage, opened)
})

test('a wreck in orbit keeps its motion in a checkpoint, and outcomes reach its hull like that of a ship', () => {
  const orbiting = { wreckId: 'w', shipId: 'w', frame, createdAt: '5', structure: [], flight: { tick: '10', spin: [1, 0, 0] } }, lying = { ...orbiting, wreckId: 'ground', flight: undefined }
  const born = applyChange({ ...emptyWorld, wrecks: { ground: lying } }, { wreck: orbiting, wreckPeriod: 2 })
  const kept = restoreOnline(captureOnline(born))
  assert.deepEqual([kept.wrecks, kept.wreckPeriod], [{ w: orbiting }, 2])
  // Its hull flies, docks and turns like a ship. A wreck on the ground does not.
  const hulls = hullsOf({ ...born, ships: { scout: { shipId: 'scout', frame } } })
  assert.deepEqual([Object.keys(hulls), hulls.w.docking, hulls.w.stabilizers, hulls.w.door], [['scout', 'w'], 'allowed', 'allowed', 'closed'])
  const unit = { id: 'gear:0:a', mount: 'bow-port', originId: 'scout', remaining: '1/1' }
  const fitted = applyChange(born, { hulls: [{ shipId: 'w', units: [unit] }] })
  assert.deepEqual([fitted.wrecks.w, fitted.ships], [{ ...orbiting, units: [unit] }, {}])
  assert.deepEqual(applyChange(fitted, { hulls: [{ shipId: 'w', units: [] }] }).wrecks.w, orbiting)
  // In recovery an outcome also brings back how the hull moved at its tick. Live, it went on since then.
  const flown = [{ ...hulls.w, flight: { tick: '20' }, units: [unit] }]
  assert.deepEqual(applyChange(born, { flown }).wrecks.w, { ...orbiting, flight: { tick: '20' }, units: [unit] })
  assert.deepEqual(applyChange({ ...born, machineTick: '30' }, { flown }).wrecks.w, orbiting)
  const { wrecks, wreckPeriod } = applyChange(fitted, { gone: 'w' })
  assert.deepEqual([Object.keys(wrecks), wreckPeriod], [['ground'], 2])
})

test('each period brings at most one wreck into orbit, as soon as none is there', () => {
  const orbital = openOrbitalWrecks({}, { station: {} }, {}), period = ORBITAL_WRECK.periodTicks, due = (tick, state = {}) => orbital.due({ wrecks: {}, ...state }, String(tick))
  const there = { w: { flight: {} } }, lying = { w: {} }
  assert.deepEqual([due(60), due(61), due(60, { wrecks: lying })], [{ kind: 'orbital-wreck', period: 0 }, undefined, { kind: 'orbital-wreck', period: 0 }])
  assert.equal(due(period - 60, { wreckPeriod: 0 }), undefined)
  assert.deepEqual(due(period, { wreckPeriod: 0 }), { kind: 'orbital-wreck', period: 1 })
  assert.equal(due(period * 3, { wreckPeriod: 0, wrecks: there }), undefined)
  assert.deepEqual(due(period * 3 + 60, { wreckPeriod: 0 }), { kind: 'orbital-wreck', period: 3 })
  // Its orbit counts from the station.
  assert.equal(openOrbitalWrecks({}, { station: null }, {}).due({ wrecks: {} }, '60'), undefined)
})
