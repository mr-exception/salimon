import { generateCoreFuel } from './coreFuelQueue.ts'
import type { CountedMaintenance } from './countedMaintenance.ts'
import { allocatePowerTick, type PowerLedger, type PowerRequest } from './flightPhysics/powerLedger.ts'
import { BENCH_INPUT_ID, benchTickCost, settleBenchRepair, stepBench } from './gearBench.ts'
import { integer } from './itemInventory/ledger.ts'
import { RESOURCE_CATALOG } from './resourceCatalog.ts'
import type { CountItemCatalog, ResourceDeposit } from './resourceInventory.ts'
import { validateResourceLedger, type ResourceLedger, type ResourceStoreCatalog } from './resourceLedger.ts'
import { scoutFuelCatalog } from './scoutCountedFuel.ts'
import { SCOUT_CORE_FUEL_ID } from './scoutEnergyCore.ts'
import { FABRICATOR_INPUT_ID, FABRICATOR_WATTS, stepFabricator } from './scoutFabricator.ts'

/** The authority pins configuration independently of the snapshot. This slice owns one Scout. */
export interface CountedMachineSnapshot {
  readonly shipId: 'ship:scout'
  readonly tick: number
  readonly power: PowerLedger
  readonly ledger: ResourceLedger & Required<Pick<ResourceLedger, 'coreFuel' | 'fabricator' | 'bench' | 'convertedGrams'>>
}

interface CountedMachineConfiguration {
  readonly items: CountItemCatalog
  readonly sources: Readonly<Record<string, ResourceDeposit>>
  readonly stores: ResourceStoreCatalog
  readonly maintenance?: CountedMaintenance
  readonly maxGenerationWatts: number
  readonly fabricatorPriority: number
  readonly benchPriority: number
}

interface VerifiedMachineTick {
  readonly shipId: CountedMachineSnapshot['shipId']
  readonly tick: number
  readonly expectedRevision: number
  readonly otherRequests: readonly PowerRequest[]
}

/** Compute one candidate. The authority owns time verification, fencing and atomic publication. */
export function settleCountedMachineTick(opening: CountedMachineSnapshot, input: VerifiedMachineTick,
  config: CountedMachineConfiguration) {
  const { ledger, power } = opening
  integer(opening.tick, 0)
  integer(input.tick, 1)
  if (opening.shipId !== 'ship:scout' || input.shipId !== opening.shipId || input.tick !== opening.tick + 1 ||
      input.expectedRevision !== ledger.revision) throw Error('Stale or mismatched machine tick')
  if ([SCOUT_CORE_FUEL_ID, FABRICATOR_INPUT_ID, BENCH_INPUT_ID].some(id => Object.hasOwn(config.stores, id)) ||
      Object.values(config.stores).some(store => store.shipId !== opening.shipId)) throw Error('Invalid counted ship stores')
  if (input.otherRequests.some(request => request.consumerId === 'fabricator' || request.consumerId === 'gear-bench')) {
    throw Error('Machine consumer IDs are reserved')
  }
  const validate = (candidate: CountedMachineSnapshot['ledger']) =>
    validateResourceLedger(candidate, config.sources, config.stores, RESOURCE_CATALOG, config.items, config.maintenance)
  validate(ledger)

  const requests = [...input.otherRequests]
  if (ledger.fabricator.job) requests.push({ consumerId: 'fabricator', eligibility: 'ordinary',
    priority: config.fabricatorPriority, watts: FABRICATOR_WATTS, shortage: 'pause' })
  if (ledger.bench.job) requests.push({ consumerId: 'gear-bench', eligibility: 'ordinary',
    priority: config.benchPriority, watts: benchTickCost(ledger.bench.job), shortage: 'pause' })

  const catalog = scoutFuelCatalog(config.items)
  const watts = config.maxGenerationWatts
  integer(watts, 0)
  // Ask how much the queue could deliver this tick. Only the accepted quanta retire fuel.
  const offer = generateCoreFuel(catalog, ledger.coreFuel, watts, BigInt(watts))
  const allocation = allocatePowerTick(power, power.revision, requests, { maxWatts: watts, availableQ: Number(offer.generatedJ60) })
  const fuel = allocation.generatedQ === Number(offer.generatedJ60) ? offer
    : generateCoreFuel(catalog, ledger.coreFuel, watts, BigInt(allocation.generatedQ))
  const convertedGrams = { ...ledger.convertedGrams }
  for (const id of fuel.completed) {
    const retired = (convertedGrams[id] ?? 0) + config.items[id]!.gramsPerItem
    integer(retired, 1)
    convertedGrams[id] = retired
  }
  const paid = (consumerId: string) => allocation.grants.find(grant => grant.consumerId === consumerId)?.fundedQ ?? 0
  const fabricator = stepFabricator(ledger.fabricator, paid('fabricator'))
  const bench = stepBench(ledger.bench, paid('gear-bench'))
  const equipment = settleBenchRepair(ledger.bench, bench, ledger.inventory.equipment!)
  const revision = ledger.revision + 1
  integer(revision, 0)
  const nextLedger = { ...ledger, revision, coreFuel: fuel.queue, convertedGrams,
    fabricator, bench, inventory: { ...ledger.inventory, equipment } }
  validate(nextLedger)
  const snapshot: CountedMachineSnapshot = { ...opening, tick: input.tick, power: allocation.state, ledger: nextLedger }
  return { snapshot, generatedQ: allocation.generatedQ, spentQ: allocation.spentQ, grants: allocation.grants }
}
