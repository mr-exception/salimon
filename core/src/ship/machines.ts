import { podLoadId } from '../characters/pod-power.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog.ts'
import * as q from '../crafting/exact.ts'
import { exactCraftingCounts, reserveCraftingStock, type CraftingStore } from '../crafting/craftingSources.ts'
import { SUIT_REPAIR_ID, benchGrams, claimGear, gearIngredients, startGearJob, stepGearBench, validateGearBench,
  type GearBench } from '../crafting/gear-bench.ts'
import { GEAR_DEFINITIONS } from '../crafting/equipment.ts'
import { depositGear, withdrawGear } from '../crafting/gear-custody.ts'
import { benchTickCost, BENCH_WATTS, suitRepairIngredients } from '../crafting/gear-recipes.ts'
import { resourceInventoryUsage, type ResourceInventory } from '../crafting/resourceInventory.ts'
import { claimFabricatorOutput, fabricatorGrams, fabricatorRecipe, FABRICATOR_WATTS, startCountedFabricator,
  stepFabricator, validateFabricator, type FabricatorState } from '../crafting/scoutFabricator.ts'
import { countedFuelGrams, exchangeCoreFuel, settleCoreTick, validateCountedFuel, type CoreFuelExchange,
  type CountedFuelCustody } from '../power/countedCore.ts'
import { validatePowerLedger, type PowerLedger, type PowerRequest } from '../power/powerLedger.ts'
import { commissionPod, podLoads, podWorkQ, repairPod, stepPod, upgradePod, validateLivePod, type LivePod } from './live-pod.ts'
import { emptyLockerStore, lockerBuilt, lockerFunded, lockerGrams, lockerStoreId, requestLocker, stepLocker, validateLocker, type LockerRequest,
  type UtilityLocker } from './utility-locker.ts'
import { commission, commissioning, energyLeft, repairScoutModule, SCOUT_MODULE_BALANCE, upgradeScoutModule, validateScoutModules, wearByEnergy,
  type ScoutModules, type UpgradedProperty, type WornByEnergy } from './scout-modules.ts'

/** Everything aboard one ship that changes with paid time. All values survive JSON unchanged. */
export interface ShipMachines {
  readonly power: PowerLedger
  readonly fuel: CountedFuelCustody
  /** What the cockpit and artificial gravity draw together, whoever is aboard. */
  readonly systemsWatts: number
  readonly fabricator: FabricatorState
  readonly bench: GearBench
  /** Condition and levels of what is installed. */
  readonly modules: ScoutModules
  /** Whether the latest pulse of the scanner was paid for. Absent on ships from before the live scanner. */
  readonly scanner?: { readonly pulsed: boolean }
  /** Absent until the owner reads the pod that belongs to the ship. */
  readonly pod?: LivePod
  /** Absent while its mount is empty. */
  readonly locker?: UtilityLocker
}

/** The goods that one request can move: a character's load, the ship stores it may use, and the machines. */
export interface MachineGoods {
  readonly inventory: ResourceInventory
  readonly stores: Readonly<Record<string, CraftingStore>>
  readonly machines: ShipMachines
}

export type MachineRequest =
  | CoreFuelExchange
  | LockerRequest
  | { readonly kind: 'start'; readonly machine: 'fabricator' | 'bench'; readonly recipeId: string }
  | { readonly kind: 'claim'; readonly machine: 'fabricator' | 'bench'; readonly jobId: number }
  | { readonly kind: 'repair'; readonly gearId: string; readonly amount: string }
  | { readonly kind: 'repair-module'; readonly module: WornByEnergy | 'pod'; readonly minerals: number }
  | { readonly kind: 'upgrade-module'; readonly module: keyof ScoutModules | 'pod'; readonly property: UpgradedProperty; readonly level: number }

export function validateShipMachines(machines: ShipMachines): ShipMachines {
  validatePowerLedger(machines.power)
  validateCountedFuel(machines.fuel)
  if (!Number.isSafeInteger(machines.systemsWatts) || machines.systemsWatts < 0) throw Error('Invalid ship systems draw')
  validateFabricator(machines.fabricator)
  validateGearBench(machines.bench)
  validateScoutModules(machines.modules)
  if (machines.pod) validateLivePod(machines.pod)
  if (machines.scanner && typeof machines.scanner.pulsed !== 'boolean') throw Error('Invalid ship scanner')
  if (machines.locker) validateLocker(machines.locker)
  return machines
}

/** Ship systems may run on partial power, but never on the emergency reserve. */
const systemsId = 'ship-systems'
const systemsLoad = (systemsWatts: number): PowerRequest[] => systemsWatts ? [{ consumerId: systemsId, eligibility: 'critical',
  priority: 0, watts: systemsWatts, shortage: 'degrade' }] : []

const scannerId = 'scanner', scannerWatts = 300, scannerPulseJ = 1_000
/** The scanner of every ship sends its pulses at the same ticks. */
export const SCANNER_PULSE_TICKS = 300

const upgradeId = (id: string) => `${id}-upgrade`
const upgradeLoads = ({ modules, pod }: Pick<ShipMachines, 'modules' | 'pod'>) => [...commissioning(modules),
  ...(pod && podWorkQ(pod) ? [{ id: 'pod', remainingQ: podWorkQ(pod) }] : [])].map(({ id, remainingQ }) => ({ remainingQ,
  request: { consumerId: upgradeId(id), priority: 2, watts: Math.min(SCOUT_MODULE_BALANCE.upgradeWatts, remainingQ) } }))

/** Ship systems and an occupied pod draw first, then the Fabricator, the bench, module upgrades and the scanner. */
function requests({ systemsWatts, fabricator, bench, modules, pod, scanner }: ShipMachines, pulse: boolean): PowerRequest[] {
  return [...systemsLoad(systemsWatts), ...(pod ? podLoads(pod) : []), ...[
    ...(fabricator.job ? [{ consumerId: 'fabricator', priority: 0, watts: FABRICATOR_WATTS }] : []),
    ...(bench.job ? [{ consumerId: 'gear-bench', priority: 1, watts: benchTickCost(bench.job) }] : []),
    ...upgradeLoads({ modules, pod }).map(({ request }) => request),
    ...(scanner ? [{ consumerId: scannerId, priority: 3, watts: scannerWatts + (pulse ? scannerPulseJ * 60 : 0) }] : []),
  ].map((load): PowerRequest => ({ ...load, eligibility: 'ordinary', shortage: 'pause' }))]
}

/** Known future draw over the horizon while someone sleeps in the pod: ship systems and the scanner with its average
 * draw throughout, and each job under way until it ends. Work on the pod itself waits for them, and their own draw is not included. */
export function machineLoadPhases({ systemsWatts, fabricator, bench, modules, scanner }: ShipMachines, horizonTicks: number) {
  const scanning = scanner ? [{ request: { consumerId: scannerId, priority: 3, watts: scannerWatts + scannerPulseJ * 60 / SCANNER_PULSE_TICKS } }] : []
  const jobs = [
    { ticks: fabricator.job?.remainingTicks ?? 0, request: { consumerId: 'fabricator', priority: 0, watts: FABRICATOR_WATTS } },
    { ticks: bench.job?.remainingTicks ?? 0, request: { consumerId: 'gear-bench', priority: 1, watts: BENCH_WATTS } },
    ...upgradeLoads({ modules }).map(({ remainingQ, request }) => ({ ticks: Math.ceil(remainingQ / SCOUT_MODULE_BALANCE.upgradeWatts), request })),
  ].filter(({ ticks }) => ticks).sort((a, b) => a.ticks - b.ticks)
  let elapsed = 0
  return [...jobs, { ticks: horizonTicks }].flatMap(({ ticks }, index) => {
    const phase = { ticks: Math.min(ticks, horizonTicks) - elapsed, other: [...systemsLoad(systemsWatts), ...[...jobs.slice(index), ...scanning].map(({ request }): PowerRequest =>
      ({ ...request, eligibility: 'ordinary', shortage: 'pause' }))] }
    elapsed += phase.ticks
    return phase.ticks ? [phase] : []
  })
}

/** One live tick, with or without a `pulse` of the scanner. The same object means nothing changed. */
export function stepShipMachines(machines: ShipMachines, shipId: string, pulse = false): ShipMachines {
  const next = stepPowered(machines, shipId, pulse), locker = next.locker && stepLocker(next.locker)
  return locker === next.locker ? next : { ...next, locker }
}

/** Loads draw first, then fuel converts into the free capacity. */
function stepPowered(machines: ShipMachines, shipId: string, pulse: boolean): ShipMachines {
  const { power, fuel, systemsWatts, fabricator, bench, modules, pod, scanner } = machines
  // A worn-out Core keeps its charge and its fuel, but converts nothing.
  const rated = Math.min(fuel.maxWatts, energyLeft(modules, 'core'))
  const loads = requests(machines, pulse)
  const working = loads.some(({ consumerId }) => consumerId !== systemsId && consumerId !== scannerId) || (systemsWatts && power.freeQ) ||
    (scanner && power.freeQ >= scannerWatts)
  const converting = rated > 0 && fuel.queue.some(slot => slot !== null) && validatePowerLedger(power) < power.capacityQ
  if (!working && !converting) {
    const idle = pod && stepPod(pod, 0, power.freeQ + power.safetyQ)
    const missed = pulse && scanner?.pulsed
    return idle === pod && !missed ? machines : { ...machines, ...(idle && { pod: idle }), ...(missed && { scanner: { pulsed: false } }) }
  }
  const { allocation, ...converted } = settleCoreTick(power, { ...fuel, maxWatts: rated }, loads)
  const paid = (consumerId: string) => allocation.grants.find(grant => grant.consumerId === consumerId)?.fundedQ ?? 0
  const { freeQ, safetyQ } = allocation.state
  const rested = pod && commissionPod(stepPod(pod, paid(podLoadId(pod.power.podId)), freeQ + safetyQ), paid(upgradeId('pod')))
  return { ...machines, ...(rested && { pod: rested }), ...(scanner && { scanner: pulse ? { pulsed: paid(scannerId) > 0 } : scanner }), power: allocation.state, fuel: converted.fuel ? { ...converted.fuel, maxWatts: fuel.maxWatts } : fuel, systemsWatts,
    modules: commission(wearByEnergy(modules, 'core', allocation.generatedQ), id => paid(upgradeId(id))), fabricator: stepFabricator(fabricator, paid('fabricator')),
    bench: stepGearBench(bench, paid('gear-bench'), jobId => `gear:0:bench-${shipId}-${jobId}`) }
}

const inventoryGrams = (inventory: ResourceInventory) => resourceInventoryUsage(inventory, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG).grams
/** Everything that one ship holds. */
export const aboardGrams = ({ stores, machines: { fuel, fabricator, bench, locker } }: Omit<MachineGoods, 'inventory'>) =>
  countedFuelGrams(fuel) + fabricatorGrams(fabricator) + benchGrams(bench) + lockerGrams(locker) +
  Object.values(stores).reduce((total, { items = {}, capacitySlots = 0, ...store }) => total + inventoryGrams({ ...store, items, capacitySlots }), 0)
const goodsGrams = (goods: MachineGoods) => inventoryGrams(goods.inventory) + aboardGrams(goods)

function installed({ pod }: ShipMachines): LivePod {
  if (!pod) throw Error('Ship has no pod')
  return pod
}

function scaled(value: number, multiplier: string): number {
  const [n, d] = q.mul(q.ratio(BigInt(value)), q.decode(multiplier))
  if (d !== 1n || !Number.isSafeInteger(Number(n))) throw Error('Module level has no whole rating')
  return Number(n)
}

/** Storage is out of use while it is being upgraded, and a locker until it is built. */
export const storeUsable = ({ modules, locker }: ShipMachines, storeId: string, shipId: string) =>
  storeId === lockerStoreId(shipId) ? lockerBuilt(locker) : !modules.storage.commissioning

/** Module work uses its material up. Everything else only moves goods. */
function transition(goods: MachineGoods, request: MachineRequest, shipId: string): MachineGoods & { readonly spentGrams?: number } {
  const { inventory, stores, machines } = goods
  const usable = new Set(Object.keys(stores).filter(id => storeUsable(machines, id, shipId)))
  const reserve = (carried: ResourceInventory, ingredients: Readonly<Record<string, number>>) =>
    reserveCraftingStock({ inventory: carried, stores }, stores, { shipId, authorizedContainerIds: usable },
      ingredients, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  switch (request.kind) {
    case 'load':
    case 'take': {
      const { fuel, inventory: carried } = exchangeCoreFuel(machines.fuel, inventory, request)
      return { stores, inventory: carried, machines: { ...machines, fuel } }
    }
    case 'start': {
      const { machine, recipeId } = request
      const reserved = reserve(inventory, machine === 'bench' ? gearIngredients(recipeId)
        : exactCraftingCounts(fabricatorRecipe(recipeId).materials, WHOLE_ITEM_CATALOG))
      return { inventory: reserved.inventory, stores: reserved.stores, machines: { ...machines, ...(machine === 'bench'
        ? { bench: startGearJob(machines.bench, recipeId, reserved.reservedGrams) }
        : { fabricator: startCountedFabricator(machines.fabricator, recipeId, reserved.reservedGrams) }) } }
    }
    case 'claim': {
      const { machine, jobId } = request
      if (machine === 'fabricator') {
        const claimed = claimFabricatorOutput(machines.fabricator, inventory, jobId, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
        return { stores, inventory: claimed.inventory, machines: { ...machines, fabricator: claimed.fabricator } }
      }
      const { gear, bench } = claimGear(machines.bench, jobId)
      return { stores, inventory: depositGear(inventory, gear), machines: { ...machines, bench } }
    }
    case 'repair': {
      const { gearId, amount } = request
      const withdrawn = withdrawGear(inventory, gearId)
      if (GEAR_DEFINITIONS[withdrawn.gear[0]!.definitionId]!.kind !== 'suit') throw Error('Only a suit can be repaired')
      const reserved = reserve(withdrawn.inventory, suitRepairIngredients({ amount }))
      return { inventory: reserved.inventory, stores: reserved.stores, machines: { ...machines,
        bench: startGearJob(machines.bench, SUIT_REPAIR_ID, reserved.reservedGrams, { amount, gear: withdrawn.gear }) } }
    }
    case 'plan-locker':
    case 'supply-locker':
    case 'cancel-locker': {
      const { locker: before, ...others } = machines, storeId = lockerStoreId(shipId)
      const { locker, inventory: carried } = requestLocker(before, inventory, request)
      return { inventory: carried, machines: { ...others, ...(locker && { locker }) },
        // Its storage belongs to the ship from full supply on and opens when the locker is built.
        stores: locker && lockerFunded(locker) ? { ...stores, [storeId]: emptyLockerStore(shipId) } : stores }
    }
    case 'repair-module': {
      const { module, minerals } = request
      if (module === 'pod') {
        const { pod, ...paid } = repairPod(installed(machines), minerals, inventory)
        return { stores, ...paid, machines: { ...machines, pod } }
      }
      const { modules, ...paid } = repairScoutModule(machines.modules, module, minerals, inventory)
      return { stores, ...paid, machines: { ...machines, modules } }
    }
    case 'upgrade-module': {
      const { module, property, level } = request
      if (module === 'pod') {
        if (property !== 'durability') throw Error('Unsupported module property')
        const { pod, ...paid } = upgradePod(installed(machines), level, inventory)
        return { stores, ...paid, machines: { ...machines, pod } }
      }
      const { modules, multiplier, ...paid } = upgradeScoutModule(machines.modules, module, property, level, inventory)
      const { power, fuel } = machines
      const upgraded = { stores, ...paid, machines: { ...machines, modules } }
      if (property === 'generation') return { ...upgraded, machines: { ...upgraded.machines, fuel: { ...fuel, maxWatts: scaled(fuel.maxWatts, multiplier) } } }
      if (property !== 'capacity') return upgraded
      if (module === 'core') return { ...upgraded, machines: { ...upgraded.machines, power: { ...power, capacityQ: scaled(power.capacityQ, multiplier) } } }
      // Nothing moves in or out before commissioning ends, so the larger capacity can be recorded with the payment.
      const id = 'cargo:' + shipId, store = stores[id]
      if (store?.capacitySlots === undefined) throw Error('Ship storage is not authorized')
      return { ...upgraded, stores: { ...stores, [id]: { ...store, capacityGrams: scaled(store.capacityGrams, multiplier),
        capacitySlots: scaled(store.capacitySlots, multiplier) } } }
    }
  }
}

/** Settle one request all or nothing, and account for every gram. */
export function requestMachines(goods: MachineGoods, request: MachineRequest, shipId: string): MachineGoods {
  const { spentGrams = 0, ...next } = transition(goods, request, shipId)
  if (goodsGrams(next) + spentGrams !== goodsGrams(goods)) throw Error('Ship machine mass changed')
  return next
}
