import assert from 'node:assert/strict'
import { test } from 'node:test'
import { freshGearBench } from '../../core/src/crafting/gear-bench.ts'
import { decodeCoreFuelQueue } from '../../core/src/power/coreFuelQueue.ts'
import { PLAYTEST_FUEL_CATALOG_VERSION, scoutFuelCatalog } from '../../core/src/power/scoutFuelCatalog.ts'
import { freshScoutModules } from '../../core/src/ship/scout-modules.ts'
import { requestMachines, stepShipMachines, type ShipMachines } from '../../core/src/ship/machines.ts'
import { settleCountedMachineTick, type CountedMachineSnapshot } from './countedMachineSettlement.ts'
import { freshEquipment } from './equipment.ts'
import { benchTickCost, freshBench, GEAR_RECIPES } from './gearBench.ts'
import { WHOLE_ITEM_CATALOG } from './resourceCatalog.ts'
import { startingResourceInventory } from './resourceInventory.ts'
import { FABRICATOR_RECIPE_ID, freshFabricator } from './scoutFabricator.ts'

test('Core pays for fuel, Fabricator and bench work tick for tick like the browser', () => {
  const recipeId = 'module:radiation:t1'
  const fuelCatalog = scoutFuelCatalog(PLAYTEST_FUEL_CATALOG_VERSION)
  const power = { version: 1, revision: 0, capacityQ: 9_000_000, freeQ: 300_000, safetyTargetQ: 0, safetyQ: 0, reservations: [] } as const
  const queue = [{ itemId: 'mineral', generatedJ60: '29000000' }, null, { itemId: 'biomass', generatedJ60: '0' }, null, null]
  let core: ShipMachines = { power, systemsWatts: 0, bench: freshGearBench(), fabricator: freshFabricator(), modules: freshScoutModules(),
    fuel: { catalogVersion: PLAYTEST_FUEL_CATALOG_VERSION, maxWatts: 6000, queue, converted: {} } }
  for (const [machine, id] of [['fabricator', FABRICATOR_RECIPE_ID], ['bench', recipeId]] as const) {
    core = requestMachines({ machines: core, stores: {}, inventory: { ...startingResourceInventory(), items: { mineral: 1 } } },
      { kind: 'start', machine, recipeId: id }, 'scout').machines
  }
  const sources = { ore: { id: 'ore', resourceId: 'mineral', remainingCount: 4 }, plant: { id: 'plant', resourceId: 'biomass', remainingCount: 1 } }
  const config = { items: WHOLE_ITEM_CATALOG, stores: {}, sources, maxGenerationWatts: 6000, fabricatorPriority: 0, benchPriority: 1 }
  let browser: CountedMachineSnapshot = { shipId: 'ship:scout', tick: 0, power, ledger: { revision: 0, stores: {},
    inventory: { ...startingResourceInventory(), equipment: freshEquipment() }, convertedGrams: {},
    sources: { ore: { ...sources.ore, remainingCount: 1 }, plant: { ...sources.plant, remainingCount: 0 } },
    coreFuel: decodeCoreFuelQueue(fuelCatalog, queue), fabricator: core.fabricator,
    bench: { ...freshBench(), started: 1, job: { id: 1, recipeId, remainingTicks: GEAR_RECIPES[recipeId]!.ticks, powerPaused: false } } } }
  for (let tick = 0; tick < 1500; tick++) {
    browser = settleCountedMachineTick(browser, { shipId: 'ship:scout', tick: browser.tick + 1, expectedRevision: tick, otherRequests: [] }, config).snapshot
    core = stepShipMachines(core, 'scout')
    const { ledger } = browser
    assert.equal(core.power.freeQ, browser.power.freeQ)
    assert.deepEqual(decodeCoreFuelQueue(fuelCatalog, core.fuel.queue), ledger.coreFuel)
    assert.deepEqual(core.fabricator, ledger.fabricator)
    const { job, tray } = core.bench
    assert.deepEqual([job?.remainingTicks, job?.powerPaused, tray?.recipeId], [ledger.bench.job?.remainingTicks, ledger.bench.job?.powerPaused, ledger.bench.tray?.recipeId])
    if (job) assert.equal(benchTickCost(job), 2000)
  }
  assert.ok(core.bench.tray && core.fabricator.tray)
  assert.deepEqual(core.fuel.converted, { mineral: 1 })
})
