import { encodeCoreFuelQueue } from '../power/coreFuelQueue.ts'
import { validateCountedFuel, type CountedFuelCustody } from '../power/countedCore.ts'
import { validatePowerLedger, type PowerLedger } from '../power/powerLedger.ts'
import { PLAYTEST_FUEL_CATALOG_VERSION, SCOUT_FUEL_CATALOG_VERSION, scoutFuelCatalog } from '../power/scoutFuelCatalog.ts'

/** The Energy Core that a publication gives every new Scout. */
export interface StarterCore {
  readonly power: PowerLedger
  readonly maxWatts: number
  readonly systemsWatts: number
}

interface Core {
  readonly power: PowerLedger
  readonly fuel: CountedFuelCustody
  readonly systemsWatts?: number
}

/** Give a Scout from before the approved balance the same Core as a new one, at the same starting charge.
 * Its loaded items stay, and the item being converted keeps the fraction it has left.
 * Everything else, including a refitted Core, returns unchanged.
 */
export function refitStarterCore<T extends Core>(core: T, starter: StarterCore): T {
  const { power, fuel } = core
  if (fuel.catalogVersion !== PLAYTEST_FUEL_CATALOG_VERSION) return core
  validatePowerLedger(power)
  if (power.reservations.length) throw Error('A Core with reserved flight energy cannot be refitted')
  const catalogVersion = SCOUT_FUEL_CATALOG_VERSION
  const [before, after] = [scoutFuelCatalog(fuel.catalogVersion), scoutFuelCatalog(catalogVersion)]
  const queue = validateCountedFuel(fuel).map(slot => slot && { ...slot, generatedJ60:
    slot.generatedJ60 * BigInt(after.get(slot.itemId).yieldJoules) / BigInt(before.get(slot.itemId).yieldJoules) })
  const refitted: CountedFuelCustody = { ...fuel, catalogVersion, maxWatts: starter.maxWatts, queue: encodeCoreFuelQueue(queue) }
  validateCountedFuel(refitted)
  return { ...core, power: { ...starter.power, revision: power.revision }, fuel: refitted, systemsWatts: starter.systemsWatts }
}
