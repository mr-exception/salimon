import { coreFuelMass, generateCoreFuel, validateCoreFuelQueue, type CoreFuelQueue } from './coreFuelQueue.ts'
import { ItemCatalog } from './itemInventory/ledger.ts'
import type { CountItemCatalog } from './resourceInventory.ts'
import { CORE_MAX_WATTS, CORE_YIELD_J, type CoreEnergyState, type CorePowerResult } from './scoutEnergyCore.ts'

/** Preserve the shipped browser's joules per physical unit for the interim playtest. */
export function scoutFuelCatalog(items: CountItemCatalog) {
  return new ItemCatalog(Object.entries(CORE_YIELD_J).map(([id, joulesPerGram]) => {
    const item = items[id]!
    return { id, unitGrams: item.gramsPerItem, stackLimit: item.stackSize, unique: false, yieldJoules: joulesPerGram * item.gramsPerItem }
  }))
}

export function countedFuelGrams(items: CountItemCatalog, queue: CoreFuelQueue): number {
  const { waitingGrams, activeInputGrams } = coreFuelMass(scoutFuelCatalog(items), queue)
  return Number(waitingGrams + activeInputGrams)
}

export function activeFuelEnergy(items: CountItemCatalog, queue: CoreFuelQueue): bigint {
  validateCoreFuelQueue(scoutFuelCatalog(items), queue)
  return queue.reduce((sum, slot) => sum + (slot?.generatedJ60 ?? 0n), 0n)
}

export function stepCountedFuel(core: CoreEnergyState, queue: CoreFuelQueue, items: CountItemCatalog) {
  const result = generateCoreFuel(scoutFuelCatalog(items), queue, CORE_MAX_WATTS, BigInt(core.capacityJ * 60 - core.reserveJ60))
  const reserveJ60 = core.reserveJ60 + Number(result.generatedJ60)
  const convertedGrams: Record<string, number> = {}
  for (const id of result.completed) convertedGrams[id] = (convertedGrams[id] ?? 0) + items[id]!.gramsPerItem
  return { core: { ...core, reserveJ60, conversionBudgetJ60: 0 }, quantities: {}, queue: result.queue, result: {
    status: result.generatedJ60 ? 'powered' : reserveJ60 === core.capacityJ * 60 ? 'full' : reserveJ60 ? 'idle' : 'empty',
    consumer: 'idle', drawnJ60: 0, generatedJ: Number(result.generatedJ60) / 60, convertedGrams,
  } satisfies CorePowerResult }
}
