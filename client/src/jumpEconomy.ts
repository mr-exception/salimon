import { PLAYTEST_FUEL_CATALOG_VERSION, scoutFuelCatalog } from '../../core/src/power/scoutFuelCatalog.ts'
import { quoteJump, type JumpPriceInput } from './jumpPricing.ts'

interface FuelSupply {
  readonly itemId: string
  readonly accessibleCount: number
  readonly maintenanceCount: number
  readonly gatherTicksPerItem: number
}

interface EconomyScenario {
  readonly legs: readonly JumpPriceInput[]
  readonly supply: readonly FuelSupply[]
  readonly initialChargeQ: bigint
  readonly capacityQ: bigint
  readonly protectedQ: bigint
  readonly generationWatts: number
  readonly travelTicks: bigint
  readonly auxiliaryWatts: number
}

function whole(value: number, min = 0): bigint {
  if (!Number.isSafeInteger(value) || value < min) throw RangeError('Invalid whole-item economy input')
  return BigInt(value)
}

/** Upper bound on accessible energy and lower bound on time. No unapproved yields or rate bonuses. */
export function assessJumpEconomy(scenario: EconomyScenario) {
  const { legs, initialChargeQ, capacityQ, protectedQ, travelTicks } = scenario
  if (!legs.length || protectedQ < 0n || initialChargeQ < protectedQ || initialChargeQ > capacityQ || travelTicks < 0n) {
    throw RangeError('Invalid journey budget')
  }
  const generation = whole(scenario.generationWatts, 1)
  const auxiliary = whole(scenario.auxiliaryWatts)
  const quotes = legs.map(leg => quoteJump(leg).chargeQ)
  const jumpQ = quotes.reduce((sum, charge) => sum + charge, 0n)
  const unreserved = initialChargeQ - protectedQ
  const sources = scenario.supply.map(source => {
    const count = whole(source.accessibleCount) - whole(source.maintenanceCount)
    if (count < 0n) throw RangeError('Maintenance items exceed accessible stock')
    const jPerItem = scoutFuelCatalog(PLAYTEST_FUEL_CATALOG_VERSION).get(source.itemId).yieldJoules
    return { count, qPerItem: BigInt(jPerItem) * 60n, ticksPerItem: whole(source.gatherTicksPerItem, 1) }
  })
  const availableFuelQ = sources.reduce((sum, source) => sum + source.count * source.qPerItem, 0n)
  const need = jumpQ + travelTicks * auxiliary - unreserved
  const energyNeededQ = need > 0n ? need : 0n
  const generationTicks = (energyNeededQ + generation - 1n) / generation
  let remaining = energyNeededQ
  let gatheringTicks = 0n
  // Optimistic ordering by energy per gathering tick; travel, custody and deposit geography are extra costs.
  for (const source of sources.sort((a, b) => {
    const order = b.qPerItem * a.ticksPerItem - a.qPerItem * b.ticksPerItem
    return order < 0n ? -1 : order > 0n ? 1 : 0
  })) {
    const useful = remaining > 0n ? (remaining + source.qPerItem - 1n) / source.qPerItem : 0n
    const gathered = useful < source.count ? useful : source.count
    remaining -= gathered * source.qPerItem
    gatheringTicks += gathered * source.ticksPerItem
  }
  const minimumTicks = [generationTicks, gatheringTicks, travelTicks].reduce((a, b) => a > b ? a : b)
  return { jumpQ, availableFuelQ, energyNeededQ, generationTicks, gatheringTicks, minimumTicks,
    withinCapacity: quotes.every(charge => charge <= capacityQ - protectedQ),
    withinSupply: availableFuelQ >= energyNeededQ,
    withinYear: minimumTicks <= 31_557_600n * 60n }
}
