const { openStarterCatalog } = require('../../dist/world/catalog')
const { startPodPower } = require('../../dist/characters/pod-power')
const { emptyCoreFuelQueue, encodeCoreFuelQueue } = require('../../dist/power/coreFuelQueue')
const { SCOUT_FUEL_CATALOG_VERSION } = require('../../dist/power/scoutFuelCatalog')
const { freshFabricator } = require('../../dist/crafting/scoutFabricator')
const { freshGearBench } = require('../../dist/crafting/gear-bench')
const { startingResourceInventory } = require('../../dist/crafting/resourceInventory')
const { freshScoutModules } = require('../../dist/ship/scout-modules')

const regionId = 'starter-region'
const planetFrame = (position = [1.25, 2.5, -3.0000000001]) => ({ version: 1, kind: 'planet-fixed', regionId, supportId: 'planet-1', position })

/** The stored records of a character with its Scout and pod, as Core writes them for a new one. Not tied to a running world. */
async function starterRecords({ runId, accountId, shipId = 'ship-of-' + runId, podId = 'pod-of-' + runId, run = {}, items }) {
  const { world: { starter: { manifest } } } = await openStarterCatalog()
  const cargoId = 'cargo:' + shipId, podFrame = { version: 1, kind: 'ship-local', regionId, supportId: shipId, position: [0, 0, 0] }
  return {
    characters: { _id: runId, version: 1, accountId, actorId: 'actor:' + accountId, ownedShipId: shipId, status: 'alive', revision: 1, frame: planetFrame(),
      carried: { regionId, shipId, revision: 0, inventory: { ...startingResourceInventory(), items: items ?? manifest.characterItems } }, ...run },
    character_ship_ownership: { _id: shipId, version: 1, runId },
    stasis_pods: { _id: podId, version: 1, shipId, frame: podFrame, status: 'functional', revision: 1, power: startPodPower(podId, manifest.pod) },
    spawn_bindings: { _id: JSON.stringify([runId, '1']), version: 1, runId, podId, revision: 0, active: true },
    ship_custody: { _id: JSON.stringify([regionId, shipId]), regionId, shipId, revision: 0, watermark: 0, containers: [{ id: cargoId, shipId }], craftingGrants: [{ actorId: 'actor:' + accountId, containerIds: [cargoId] }],
      state: { shipId, starter: { version: 1, runId, podId, landed: planetFrame() }, fabricator: freshFabricator(), bench: freshGearBench(), modules: freshScoutModules(),
        stores: { [cargoId]: { id: cargoId, shipId, items: manifest.cargoItems, quantities: {}, capacityGrams: manifest.cargoCapacityGrams, capacitySlots: manifest.cargoCapacitySlots } },
        funding: { power: manifest.core.power, systemsWatts: manifest.core.systemsWatts, clock: null, fuel: { catalogVersion: SCOUT_FUEL_CATALOG_VERSION, queue: encodeCoreFuelQueue(emptyCoreFuelQueue()), converted: {}, maxWatts: manifest.core.maxWatts } } } },
  }
}
async function insertRecords(db, all) {
  for (const name of Object.keys(all[0])) await db.collection(name).insertMany(all.map(records => records[name]).filter(Boolean))
}

module.exports = { insertRecords, planetFrame, regionId, starterRecords }
