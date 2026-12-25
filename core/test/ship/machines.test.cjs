const assert = require('node:assert/strict')
const { test } = require('node:test')
const { freshGearBench, validateGearBench } = require('../../dist/crafting/gear-bench')
const { freshFabricator, FABRICATOR_RECIPE_ID, RATION_ID } = require('../../dist/crafting/scoutFabricator')
const { emptyCoreFuelQueue } = require('../../dist/power/coreFuelQueue')
const { PLAYTEST_FUEL_CATALOG_VERSION, SCOUT_FUEL_CATALOG_VERSION } = require('../../dist/power/scoutFuelCatalog')
const { startPodPower } = require('../../dist/characters/pod-power')
const { installedPod, podFailed, podView } = require('../../dist/ship/live-pod')
const { aboardGrams, machineLoadPhases, requestMachines, stepShipMachines, validateShipMachines } = require('../../dist/ship/machines')
const { energyLeft, freshScoutModules, moduleView, upgradeView, wearByEnergy } = require('../../dist/ship/scout-modules')
const { finishLocker } = require('../../dist/ship/utility-locker')
const { refitStarterCore } = require('../../dist/ship/starter-refit')

const shipId = 'scout', hold = 'cargo:scout', locker = 'cargo:locker'
const suit = (id, remaining = '1000/1', kind = 'inventory') => ({ id, definitionId: 'suit:basic', remaining, location: { kind } })
const installed = (id, suitId, slot = 0) => ({ id, definitionId: 'module:temperature:t1', remaining: '1000/1', location: { kind: 'installed', suitId, slot } })
const load = (items = {}, instances) => ({ capacityGrams: 10_000, capacitySlots: 12, quantities: {}, items,
  ...(instances && { equipment: { version: 1, generation: 0, instances } }) })
const store = (id, items) => ({ id, shipId, capacityGrams: 50_000, capacitySlots: 12, quantities: {}, items })
const machines = ({ chargeQ = 30_000_000, capacityQ = 120_000_000 } = {}) => ({
  power: { version: 1, revision: 0, capacityQ, freeQ: chargeQ, safetyTargetQ: 0, safetyQ: 0, reservations: [] },
  fuel: { catalogVersion: PLAYTEST_FUEL_CATALOG_VERSION, maxWatts: 10_000, queue: [...emptyCoreFuelQueue()], converted: {} },
  systemsWatts: 0, fabricator: freshFabricator(), bench: freshGearBench(), modules: freshScoutModules() })
const goods = (items, stored = {}, extra = {}) => ({ inventory: load(items), machines: machines(),
  stores: Object.fromEntries(Object.entries(stored).map(([id, held]) => [id, store(id, held)])), ...extra })
const ask = (state, request) => requestMachines(state, request, shipId)
function run(state, ticks) {
  let next = state.machines
  for (let tick = 0; tick < ticks; tick++) next = stepShipMachines(next, shipId)
  return { ...state, machines: validateShipMachines(next) }
}
/** Charge that exists or was already spent on work must equal opening charge plus converted fuel. */
const stored = ({ machines: { power } }) => power.freeQ + power.safetyQ

test('loaded fuel becomes exactly its yield, one item at a time, and stops at a full reserve', () => {
  let state = ask(goods({ mineral: 2, biomass: 1 }), { kind: 'load', slot: 0, itemId: 'mineral' })
  state = ask(state, { kind: 'load', slot: 3, itemId: 'biomass' })
  assert.deepEqual(state.inventory.items, { mineral: 1 })
  assert.throws(() => ask(state, { kind: 'load', slot: 3, itemId: 'mineral' }), /occupied/)
  assert.throws(() => ask(state, { kind: 'load', slot: 1, itemId: FABRICATOR_RECIPE_ID }), /not eligible/)
  assert.throws(() => ask(state, { kind: 'load', slot: 1, itemId: 'biomass' }), /Insufficient/)

  // Biomass yields more, so it converts first. Only untouched fuel comes back out.
  const working = run(state, 1)
  assert.equal(stored(working), 30_010_000)
  assert.equal(working.machines.fuel.queue[3].generatedJ60, '10000')
  assert.throws(() => ask(working, { kind: 'take', slot: 3 }), /Only waiting/)
  assert.deepEqual(ask(working, { kind: 'take', slot: 0 }).inventory.items, { mineral: 2 })

  const spent = run(working, 8_999)
  assert.equal(stored(spent), 30_000_000 + 60_000_000 + 30_000_000)
  assert.deepEqual(spent.machines.fuel.converted, { biomass: 1, mineral: 1 })
  assert.deepEqual(spent.machines.fuel.queue, [null, null, null, null, null])
  assert.equal(stepShipMachines(spent.machines, shipId), spent.machines)

  const full = ask({ ...spent, inventory: load({ mineral: 1 }) }, { kind: 'load', slot: 0, itemId: 'mineral' })
  assert.equal(stepShipMachines(full.machines, shipId), full.machines)
})

test('a job takes carried items first, then permitted stores, and refuses without changing anything', () => {
  const state = goods({ mineral: 1 }, { [hold]: { mineral: 1, biomass: 1 }, [locker]: { biomass: 5 } })
  const started = ask(state, { kind: 'start', machine: 'bench', recipeId: 'module:poison:t2' })
  assert.deepEqual(started.inventory.items, {})
  assert.deepEqual([started.stores[hold].items, started.stores[locker].items], [{ biomass: 1 }, { biomass: 4 }])
  assert.equal(started.machines.bench.job.reservedGrams, 2500)
  assert.throws(() => ask(started, { kind: 'start', machine: 'bench', recipeId: 'module:poison:t1' }), /Insufficient|occupied/)
  assert.throws(() => ask(state, { kind: 'start', machine: 'bench', recipeId: 'module:poison:t3' }), /Insufficient/)
  for (const machine of ['bench', 'fabricator']) {
    assert.throws(() => ask(state, { kind: 'start', machine, recipeId: 'constructor' }), /Unknown/)
  }
})

test('jobs pay for every tick, share one reserve and finish in their trays', () => {
  const start = goods({ mineral: 2 }, {}, { machines: machines({ chargeQ: 6_000_000 + 1_800_000 }) })
  let state = ask(start, { kind: 'start', machine: 'fabricator', recipeId: FABRICATOR_RECIPE_ID })
  state = ask(state, { kind: 'start', machine: 'bench', recipeId: 'module:radiation:t1' })
  assert.deepEqual(machineLoadPhases(state.machines, 5000).map(({ ticks, other }) => [ticks, other.map(load => load.consumerId).sort()]),
    [[900, ['fabricator', 'gear-bench']], [300, ['fabricator']], [3800, []]])
  assert.throws(() => ask(state, { kind: 'claim', machine: 'bench', jobId: 1 }), /Stale/)
  state = run(state, 1199)
  assert.equal(state.machines.fabricator.job.remainingTicks, 1)
  assert.equal(stored(state), 5000)
  state = run(state, 1)
  assert.equal(stored(state), 0)
  assert.equal(state.machines.fabricator.tray.jobId, 1)
  assert.deepEqual(state.machines.bench.tray.gear.map(({ id }) => id), ['gear:0:bench-scout-1'])

  // A full load leaves the output in its tray. One claim takes it once.
  const full = { ...state, inventory: load({ mineral: 10 }) }
  for (const machine of ['fabricator', 'bench']) assert.throws(() => ask(full, { kind: 'claim', machine, jobId: 1 }), /capacity/)
  const claimed = ask(ask(state, { kind: 'claim', machine: 'fabricator', jobId: 1 }), { kind: 'claim', machine: 'bench', jobId: 1 })
  assert.deepEqual(claimed.inventory.items, { [FABRICATOR_RECIPE_ID]: 1 })
  assert.equal(claimed.inventory.equipment.instances[0].definitionId, 'module:radiation:t1')
  assert.throws(() => ask(claimed, { kind: 'claim', machine: 'bench', jobId: 1 }), /Stale/)
})

test('the Fabricator turns one biomass into one ration of the same mass', () => {
  const state = goods({ mineral: 1 }, { [hold]: { biomass: 1 } })
  const start = { kind: 'start', machine: 'fabricator', recipeId: RATION_ID }
  assert.throws(() => ask(goods({ mineral: 4 }), start), /Insufficient/)
  const started = ask(state, start)
  assert.deepEqual([started.inventory.items, started.stores[hold].items, started.machines.fabricator.job.reservedGrams], [{ mineral: 1 }, {}, 500])
  const done = run(started, 1200)
  assert.deepEqual(done.machines.fabricator.tray, { jobId: 1, itemId: RATION_ID, count: 1 })
  assert.deepEqual(ask(done, { kind: 'claim', machine: 'fabricator', jobId: 1 }).inventory.items, { mineral: 1, [RATION_ID]: 1 })
})

test('without charge a job waits unchanged and resumes where it stopped', () => {
  const start = goods({ mineral: 2 }, {}, { machines: machines({ chargeQ: 12_000 }) })
  let state = run(ask(start, { kind: 'start', machine: 'fabricator', recipeId: FABRICATOR_RECIPE_ID }), 500)
  assert.deepEqual([state.machines.fabricator.job.remainingTicks, state.machines.fabricator.job.powerPaused, stored(state)], [1198, true, 2000])
  state = run(ask(state, { kind: 'load', slot: 0, itemId: 'mineral' }), 1200)
  assert.equal(state.machines.fabricator.tray.jobId, 1)
  // 12,000 opening charge and 12,000,000 converted, less 1,200 ticks at 5 kW.
  assert.equal(stored(state) - 12_000, 10_000 * 1200 - 5000 * 1200)
})

test('ship systems draw before jobs and never touch the emergency reserve', () => {
  const powered = machines({ chargeQ: 7000 * 900 + 5000 * 300 })
  const start = goods({ mineral: 2 }, {}, { machines: { ...powered, systemsWatts: 5000,
    power: { ...powered.power, safetyTargetQ: 60_000, safetyQ: 60_000 } } })
  assert.deepEqual(machineLoadPhases(start.machines, 100).map(({ ticks, other }) => [ticks, other.map(load => load.watts)]), [[100, [5000]]])
  let state = run(ask(start, { kind: 'start', machine: 'bench', recipeId: 'module:radiation:t1' }), 900)
  assert.equal(state.machines.bench.tray.jobId, 1)
  assert.equal(state.machines.power.freeQ, 5000 * 300)
  state = run(state, 300)
  assert.deepEqual([state.machines.power.freeQ, state.machines.power.safetyQ], [0, 60_000])
  assert.equal(stepShipMachines(state.machines, shipId), state.machines)
  for (const systemsWatts of [-1, .5, undefined]) assert.throws(() => validateShipMachines({ ...state.machines, systemsWatts }), /systems draw/)
})

test('a refit gives an earlier Scout the current starter Core and keeps its fuel and work', () => {
  const starter = { maxWatts: 20_000_000, systemsWatts: 5000, power: { version: 1, revision: 0, capacityQ: 600, freeQ: 400,
    safetyTargetQ: 50, safetyQ: 50, reservations: [] } }
  const { machines: { systemsWatts, ...before } } = run(ask(ask(goods({ mineral: 3 }), { kind: 'load', slot: 0, itemId: 'mineral' }),
    { kind: 'start', machine: 'bench', recipeId: 'module:radiation:t1' }), 750)
  const after = refitStarterCore(before, starter)
  assert.deepEqual(after, { ...before, systemsWatts: 5000, power: { ...starter.power, revision: 750 },
    fuel: { ...before.fuel, catalogVersion: SCOUT_FUEL_CATALOG_VERSION, maxWatts: 20_000_000,
      queue: [{ itemId: 'mineral', generatedJ60: '7500000000' }, null, null, null, null] } })
  assert.equal(before.fuel.queue[0].generatedJ60, '7500000')
  validateShipMachines(after)
  assert.equal(refitStarterCore(after, starter), after)
  const reservations = [{ consumerId: 'flight', remainingQ: 1 }]
  assert.throws(() => refitStarterCore({ ...before, power: { ...before.power, reservations } }, starter), /reserved/)
})

test('the Core wears by exactly the energy it converts and stops at the end of its life', () => {
  const life = 600e9 * 60
  const loaded = ask(goods({ mineral: 1 }), { kind: 'load', slot: 0, itemId: 'mineral' })
  const working = run(loaded, 9)
  assert.equal(working.machines.modules.core.durability, '399999999/400000')
  assert.equal(working.machines.modules.thruster, loaded.machines.modules.thruster)
  // Nine quanta short of its end, it converts nine more and then only keeps what it has.
  const worn = { ...loaded, machines: { ...loaded.machines, modules: wearByEnergy(loaded.machines.modules, 'core', life - 9) } }
  assert.deepEqual(moduleView(worn.machines.modules, 'core'), { condition: 0, maximum: 1000, status: 'normal', levels: {} })
  const broken = run(worn, 2)
  assert.equal(stored(broken), 30_000_009)
  assert.deepEqual([broken.machines.fuel.queue[0].generatedJ60, broken.machines.fuel.maxWatts], ['9', 10_000])
  assert.equal(moduleView(broken.machines.modules, 'core').status, 'broken')
  assert.equal(stepShipMachines(broken.machines, shipId), broken.machines)
  assert.throws(() => wearByEnergy(broken.machines.modules, 'core', 1), /wear budget/)
})

test('thrusters warn at a quarter and a tenth of their life', () => {
  const after = spent => moduleView(wearByEnergy(freshScoutModules(), 'thruster', spent * 60), 'thruster')
  assert.deepEqual([0, 149e9, 150e9, 180e9, 200e9].map(spent => after(spent).status), ['normal', 'normal', 'warning', 'critical', 'broken'])
  assert.deepEqual(after(150e9), { condition: 250, maximum: 1000, status: 'warning', levels: {} })
  const { storage, ...missing } = freshScoutModules()
  assert.throws(() => validateShipMachines({ ...machines(), modules: missing }), /Invalid ship modules/)
})

test('whole minerals restore a module at once, up to its full condition and never for nothing', () => {
  const worn = (id, spentJ) => ({ ...goods({ mineral: 5 }, { [hold]: { mineral: 9 } }), machines: { ...machines(), modules: wearByEnergy(freshScoutModules(), id, spentJ * 60) } })
  const repair = (state, module, minerals) => ask(state, { kind: 'repair-module', module, minerals })
  // 150 GJ of generation cost the Core 250 points.
  const state = worn('core', 150e9)
  for (const [module, minerals] of [['core', 0], ['core', 4], ['core', 1.5], ['thruster', 1], ['storage', 1], ['pod', 1]]) {
    assert.throws(() => repair(state, module, minerals), undefined, `${module} ${minerals}`)
  }
  const part = repair(state, 'core', 2)
  assert.deepEqual([part.machines.modules.core.durability, part.inventory.items, part.stores], ['950/1', { mineral: 3 }, state.stores])
  assert.deepEqual([part.machines.power, part.machines.fuel], [state.machines.power, state.machines.fuel])
  const whole = repair(part, 'core', 1)
  assert.deepEqual([whole.machines.modules, whole.inventory.items], [freshScoutModules(), { mineral: 2 }])
  assert.throws(() => repair(whole, 'core', 1), /waste/)
  // Only the character's own load pays.
  assert.throws(() => repair(worn('thruster', 200e9), 'thruster', 6))
  const revived = repair(worn('thruster', 200e9), 'thruster', 1)
  assert.deepEqual(moduleView(revived.machines.modules, 'thruster'), { condition: 100, maximum: 1000, status: 'critical', levels: {} })
  // A worn-out Core converts again after a part repair.
  const broken = repair(ask(worn('core', 600e9), { kind: 'load', slot: 0, itemId: 'mineral' }), 'core', 1)
  assert.ok(stored(run(broken, 1)) > stored(broken))
})

test('upgrades cost carried materials, keep the condition and reach exactly 1.5, 2 and 3 times the starter value', () => {
  const upgrade = (state, module, property, level) => ask(state, { kind: 'upgrade-module', module, property, level })
  const stock = { mineral: 8, biomass: 4 }
  let state = goods(stock)
  for (const request of [['core', 'capacity', 2], ['core', 'capacity', 0], ['core', 'speed', 1], ['thruster', 'capacity', 1], ['storage', 'durability', 1], ['pod', 'durability', 1]]) {
    assert.throws(() => upgrade(state, ...request), undefined, request.join())
  }
  // Ship storage does not pay for modules.
  assert.throws(() => upgrade(goods({ mineral: 3, biomass: 2 }, { [hold]: { mineral: 9 } }), 'core', 'capacity', 1))
  const worn = wearByEnergy(state.machines.modules, 'core', 150e9 * 60)
  state = { ...state, machines: { ...state.machines, modules: worn } }
  const seen = []
  for (const level of [1, 2, 3]) {
    for (const property of ['capacity', 'generation', 'durability']) state = upgrade({ ...state, inventory: load(stock) }, 'core', property, level)
    seen.push([state.machines.power.capacityQ / 120_000_000, state.machines.fuel.maxWatts / 10_000, moduleView(state.machines.modules, 'core').maximum, state.inventory.items])
  }
  assert.deepEqual(seen, [[1.5, 1.5, 1500, { mineral: 4, biomass: 2 }], [2, 2, 2000, { mineral: 2 }], [3, 3, 3000, {}]])
  assert.deepEqual([moduleView(state.machines.modules, 'core').condition, state.machines.power.freeQ], [750, 30_000_000])
  assert.throws(() => upgrade({ ...state, inventory: load(stock) }, 'core', 'capacity', 4), /unavailable|limit/)
  assert.deepEqual(validateShipMachines(state.machines), state.machines)
})

test('storage and thrusters are out of use until 5 kW has paid for their work, and pause without energy', () => {
  const cost = { mineral: 4, biomass: 2 }
  const upgrade = (state, module, property) => ask({ ...state, inventory: load(cost) }, { kind: 'upgrade-module', module, property, level: 1 })
  // Exactly one upgrade can be paid, and a second one needs fuel.
  const start = { ...goods({}, { [hold]: { mineral: 2, biomass: 1 } }), machines: machines({ chargeQ: 60 * 60 * 5000 + 4999 }) }
  let state = upgrade(start, 'storage', 'capacity')
  assert.deepEqual([state.inventory.items, state.stores[hold].items], [{}, { mineral: 2, biomass: 1 }])
  assert.deepEqual(upgradeView(state.machines.modules, 'storage'), { levels: {}, upgrading: { property: 'capacity', progress: 0 } })
  assert.throws(() => upgrade(state, 'storage', 'capacity'), /unavailable/)
  const job = { kind: 'start', machine: 'bench', recipeId: 'module:radiation:t1' }
  assert.throws(() => ask(state, job), /Insufficient/)
  assert.deepEqual(machineLoadPhases(state.machines, 5000).map(({ ticks, other }) => [ticks, other.length]), [[3600, 1], [1400, 0]])
  state = run(state, 3599)
  assert.ok(state.machines.modules.storage.commissioning)
  state = run(state, 1)
  assert.deepEqual([upgradeView(state.machines.modules, 'storage'), stored(state)], [{ levels: { capacity: 1 } }, 4999])
  assert.deepEqual([state.stores[hold].capacityGrams, state.stores[hold].capacitySlots], [75_000, 18])
  assert.equal(ask(state, job).stores[hold].items.mineral, 1)

  state = upgrade(state, 'thruster', 'durability')
  const waiting = run(state, 100)
  assert.deepEqual([waiting.machines.modules, stored(waiting), energyLeft(waiting.machines.modules, 'thruster')], [state.machines.modules, 4999, 0])
  assert.throws(() => ask({ ...waiting, inventory: load({ mineral: 1 }) }, { kind: 'repair-module', module: 'thruster', minerals: 1 }))
  const fuelled = run(ask({ ...waiting, inventory: load({ mineral: 1 }) }, { kind: 'load', slot: 0, itemId: 'mineral' }), 3602)
  assert.deepEqual(moduleView(fuelled.machines.modules, 'thruster'), { condition: 1000, maximum: 1500, status: 'normal', levels: { durability: 1 } })
})

test('a pod draws and wears only while occupied, may use the emergency reserve, and stays lost to an offline occupant', () => {
  const rating = { watts: 2, wearPerTick: 1, maximumDurability: 60 * 86_400 * 60 + 1, priority: 0 }
  const occupant = { runId: 'sleeper', presence: 'offline' }
  const pod = installedPod({ power: startPodPower('pod-one', rating) })
  const reserve = { version: 1, revision: 0, capacityQ: 100, freeQ: 1, safetyTargetQ: 20, safetyQ: 5, reservations: [] }
  const at = (changes, power = reserve) => ({ ...goods({}), machines: { ...machines(), power, pod: { ...pod, ...changes } } })
  const empty = run(at({}), 5)
  assert.equal(empty.machines.power.freeQ + empty.machines.power.safetyQ, 6)
  assert.deepEqual(empty.machines.pod, pod)
  // Three paid ticks, and then the pod is lost although one tick was never enough to be charged for.
  const slept = run(at({ occupant }), 3)
  assert.deepEqual([slept.machines.pod.power.durability, stored(slept)], [rating.maximumDurability - 3, 0])
  const lost = run(slept, 1)
  assert.equal(podFailed(lost.machines.pod), true)
  const charged = { ...lost, machines: { ...lost.machines, power: { ...reserve, freeQ: 50 } } }
  assert.equal(run(charged, 5).machines.pod, lost.machines.pod)
  // For someone awake, or nobody, the pod works again with its power.
  assert.equal(run({ ...charged, machines: { ...charged.machines, pod: { ...lost.machines.pod, occupant: null } } }, 1).machines.pod.power.operational, true)

  const worn = at({ occupant, power: { ...pod.power, durability: 1 } })
  assert.deepEqual([podFailed(worn.machines.pod), podFailed(run(worn, 1).machines.pod)], [false, true])
  assert.throws(() => validateShipMachines({ ...machines(), pod: { ...pod, upgrade: { levels: { durability: 1 }, commissioning: null } } }), /pod life/)
})

test('pod repairs and upgrades cost the approved materials, wait for an empty pod and keep its condition', () => {
  const rating = { watts: 2, wearPerTick: 1, maximumDurability: 60 * 86_400 * 60 + 1, priority: 0 }
  const pod = installedPod({ power: startPodPower('pod-one', rating) })
  const day = 86_400 * 60, inside = { runId: 'guest', presence: 'online' }
  const at = (items, changes) => ({ ...goods(items), machines: { ...machines({ chargeQ: 120_000_000 }), pod: { ...pod, ...changes } } })
  const repair = minerals => ({ kind: 'repair-module', module: 'pod', minerals })
  const upgrade = level => ({ kind: 'upgrade-module', module: 'pod', property: 'durability', level })
  // Seven days of sleep need a second mineral for the last one.
  const worn = { power: { ...pod.power, durability: rating.maximumDurability - 7 * day } }
  assert.equal(ask(at({ mineral: 2 }, worn), repair(1)).machines.pod.power.durability, 59 * day + 1)
  assert.deepEqual(ask(at({ mineral: 2 }, worn), repair(2)).machines.pod.power, pod.power)
  for (const [state, request] of [[at({ mineral: 3 }, worn), repair(3)], [at({ mineral: 2 }), repair(1)], [at({ mineral: 2 }, { ...worn, occupant: inside }), repair(1)],
    [at({ mineral: 4, biomass: 2 }, { occupant: inside }), upgrade(1)], [at({ mineral: 4, biomass: 2 }), upgrade(2)]]) {
    assert.throws(() => ask(state, request), undefined, JSON.stringify(request))
  }
  let state = ask(at({ mineral: 4, biomass: 2 }, worn), upgrade(1))
  assert.deepEqual([state.inventory.items, state.machines.pod.power.operational], [{}, true])
  const entered = run({ ...state, machines: { ...state.machines, pod: { ...state.machines.pod, occupant: inside } } }, 10)
  assert.deepEqual([entered.machines.pod.upgrade, stored(state) - stored(entered)], [state.machines.pod.upgrade, 20])
  state = run(state, 3600)
  assert.deepEqual([state.machines.pod.power.durability, state.machines.pod.power.rating.maximumDurability], [rating.maximumDurability - 7 * day, 90 * day + 1])
  assert.equal(120_000_000 - stored(state), 3600 * 5000)
  for (const [level, days] of [[2, 120], [3, 180]]) {
    state = run(ask({ ...state, inventory: load({ mineral: 8, biomass: 4 }) }, upgrade(level)), 3600 * level)
    assert.equal(state.machines.pod.power.rating.maximumDurability, days * day + 1)
  }
  assert.deepEqual(podView(state.machines.pod), { condition: 883, maximum: 3000, status: 'normal', levels: { durability: 3 } })
})

test('a repair holds the suit and its module, restores exactly the paid amount and hands both back', () => {
  const start = { ...goods({ mineral: 1 }), inventory: load({ mineral: 1 }, [suit('gear:0:worn', '250/1'), installed('gear:0:warm', 'gear:0:worn')]) }
  const request = { kind: 'repair', gearId: 'gear:0:worn', amount: '1/3' }
  for (const refused of [{ amount: '751/1' }, { amount: '0/1' }, { gearId: 'gear:0:warm' }, { gearId: 'gear:0:other' }]) {
    assert.throws(() => ask(start, { ...request, ...refused }))
  }
  let state = ask(start, request)
  assert.deepEqual([state.inventory.items, state.inventory.equipment.instances], [{}, []])
  // 6,000 quanta for each HP, so a third of one costs a single 2,000 tick.
  assert.equal(state.machines.bench.job.remainingTicks, 1)
  state = run(state, 1)
  assert.equal(stored(state), 30_000_000 - 2000)
  state = ask(state, { kind: 'claim', machine: 'bench', jobId: 1 })
  assert.deepEqual(state.inventory.equipment.instances.map(({ id, remaining }) => [id, remaining]), [['gear:0:worn', '751/3'], ['gear:0:warm', '1000/1']])
  assert.throws(() => ask({ ...start, inventory: load({ mineral: 1 }, [suit('gear:0:worn', '250/1', 'equipped')]) }, request), /not carried/)
})

test('the bench makes a stabilizer and restores a worn one, which nobody can wear or fit', () => {
  const start = goods({ mineral: 4, biomass: 2 }, {}, { machines: machines({ chargeQ: 120_000_000 }) })
  assert.throws(() => ask({ ...start, inventory: load({ mineral: 3, biomass: 2 }) }, { kind: 'start', machine: 'bench', recipeId: 'stabilizer:basic' }), /Insufficient/)
  let state = run(ask(start, { kind: 'start', machine: 'bench', recipeId: 'stabilizer:basic' }), 3600)
  state = ask(state, { kind: 'claim', machine: 'bench', jobId: 1 })
  const [made] = state.inventory.equipment.instances
  assert.deepEqual([state.inventory.items, made.definitionId, made.remaining, made.location], [{}, 'stabilizer:basic', '1000/1', { kind: 'inventory' }])
  const used = { ...made, remaining: '900/1' }
  state = run(ask({ ...state, inventory: load({ mineral: 1 }, [used]) }, { kind: 'repair', gearId: made.id, amount: '100/1' }), 3600)
  state = ask(state, { kind: 'claim', machine: 'bench', jobId: 2 })
  assert.deepEqual(state.inventory.equipment.instances, [made])
  for (const kind of ['equipped', 'drawer', 'bench', 'module-storage']) assert.throws(() => ask({ ...start, inventory: load({ mineral: 1 }, [{ ...used, location: { kind } }]) }, { kind: 'repair', gearId: made.id, amount: '1/1' }), undefined, kind)
})

test('a stored bench that disagrees with its own counters is refused', () => {
  const { machines: { bench } } = ask(goods({ mineral: 1 }), { kind: 'start', machine: 'bench', recipeId: 'module:radiation:t1' })
  for (const change of [{ started: 2 }, { claimed: 1 }, { job: null }, { job: { ...bench.job, remainingTicks: 901 } },
    { job: { ...bench.job, reservedGrams: 0 } }, { job: { ...bench.job, recipeId: 'repair' } }]) {
    assert.throws(() => validateGearBench({ ...bench, ...change }), /Invalid gear bench/, JSON.stringify(change))
  }
})

test('the scanner takes its power last, pays for a pulse as a whole and never uses the emergency reserve', () => {
  const scanning = extra => ({ ...machines(), scanner: { pulsed: false }, ...extra })
  const idle = state => assert.equal(stepShipMachines(state, shipId), state)
  const once = (state, pulse) => stepShipMachines(state, shipId, pulse)
  const power = { ...machines().power, freeQ: 60_600 }
  let state = once(scanning({ power }), false)
  assert.deepEqual([state.power.freeQ, state.scanner], [60_300, { pulsed: false }])
  state = once(state, true)
  assert.deepEqual([state.power.freeQ, state.scanner], [0, { pulsed: true }])
  idle(state)
  state = once(state, true)
  assert.deepEqual(state.scanner, { pulsed: false })
  assert.equal(once(state, true), state)

  // Enough for the steady draw, but not for the pulse. Nothing is paid in part.
  state = once(scanning({ power: { ...power, freeQ: 60_299 } }), true)
  assert.deepEqual([state.power.freeQ, state.scanner], [60_299, { pulsed: false }])
  // The reserve belongs to life support.
  idle(scanning({ power: { ...power, freeQ: 299, safetyTargetQ: 1_000_000, safetyQ: 1_000_000 } }))

  // A job draws first.
  const job = ask(goods({ mineral: 1 }, {}, { machines: scanning({ power: { ...power, freeQ: 2200 } }) }), { kind: 'start', machine: 'bench', recipeId: 'module:radiation:t1' })
  state = once(job.machines, false)
  assert.deepEqual([state.power.freeQ, state.bench.job.powerPaused], [200, false])
  assert.deepEqual(machineLoadPhases(job.machines, 5000).map(({ ticks, other }) => [ticks, other.map(load => [load.consumerId, load.watts])]),
    [[900, [['gear-bench', 2000], ['scanner', 500]]], [4100, [['scanner', 500]]]])
})

test('a planned locker takes its exact materials, assembles without power and only then lends its stock', () => {
  const supply = (itemId, count) => ({ kind: 'supply-locker', itemId, count }), box = 'locker:' + shipId
  const opening = goods({ mineral: 4, biomass: 2 }, { [hold]: {} })
  assert.throws(() => ask(opening, supply('mineral', 1)), /No locker/)
  assert.throws(() => ask(opening, { kind: 'cancel-locker' }), /No locker/)
  const planned = ask(opening, { kind: 'plan-locker' })
  assert.throws(() => ask(planned, { kind: 'plan-locker' }), /taken/)
  for (const wrong of [supply('mineral', 3), supply('biomass', 2), supply('ration:v1', 1), supply('mineral', 0)]) assert.throws(() => ask(planned, wrong), JSON.stringify(wrong))
  const partial = ask(planned, supply('mineral', 2))
  assert.equal(aboardGrams(partial) - aboardGrams(planned), 2000)
  assert.equal(run(partial, 400).machines.locker.completedTicks, 0)
  // A cancelled plan returns everything, but never more than fits.
  const cancelled = ask(partial, { kind: 'cancel-locker' })
  assert.deepEqual([cancelled.inventory.items, 'locker' in cancelled.machines], [{ mineral: 4, biomass: 2 }, false])
  assert.throws(() => ask({ ...partial, inventory: { ...partial.inventory, capacityGrams: 3500 } }, { kind: 'cancel-locker' }))

  // Without any charge, everything but the last tick runs by itself.
  let state = ask(partial, supply('biomass', 1))
  assert.throws(() => ask(state, { kind: 'cancel-locker' }), /all its materials/)
  assert.deepEqual(state.stores[box].items, {})
  state = run({ ...state, machines: { ...state.machines, power: { ...state.machines.power, freeQ: 0 } } }, 400)
  assert.equal(state.machines.locker.completedTicks, 299)
  assert.equal(stepShipMachines(state.machines, shipId), state.machines)
  const job = { kind: 'start', machine: 'fabricator', recipeId: FABRICATOR_RECIPE_ID }
  const filled = { ...state, inventory: load(), stores: { ...state.stores, [box]: { ...state.stores[box], items: { mineral: 3 } } } }
  assert.throws(() => ask(filled, job), /Insufficient/)
  const built = { ...filled, machines: { ...filled.machines, locker: finishLocker(filled.machines.locker) } }
  assert.deepEqual(ask(built, job).stores[box].items, { mineral: 2 })
  for (const change of [{ items: { mineral: 2 } }, { completedTicks: 301 }, { items: { mineral: 2, biomass: 1, iron: 1 } }]) {
    assert.throws(() => validateShipMachines({ ...built.machines, locker: { ...built.machines.locker, ...change } }), /Invalid utility locker/)
  }
})
