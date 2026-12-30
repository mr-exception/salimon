import { countedRepairIngredients, type CountedRepairRecipe, type Ingredients } from './counted-maintenance.ts'
import { GEAR_DEFINITIONS } from './equipment.ts'
import * as q from './exact.ts'
import { BASE_MINING_WORK } from './resourceGathering.ts'

export const BENCH_WATTS = 2000
export interface GearRecipe { readonly definitionId: string; readonly mineral: number; readonly biomass: number; readonly ticks: number }
/** Craft times, with the predecessor gram costs that interpret earlier browser receipts. */
export const GEAR_RECIPES: Readonly<Record<string, GearRecipe>> = Object.freeze(Object.fromEntries(Object.entries(GEAR_DEFINITIONS).map(([id, d]) => {
  const tier = d.tier ?? 0
  const [mineral, biomass, seconds] = d.kind === 'stabilizer' ? [4000, 1000, 60] : d.kind === 'suit' ? [2000, 1000, 60] : tier === 3 ? [3000, 1000, 60] : tier === 2 ? [1500, 500, 30]
    : d.hazard === 'temperature' ? [400, 100, 15] : d.hazard === 'radiation' ? [500, 0, 15] : [200, 300, 15]
  return [id, Object.freeze({ definitionId: id, mineral: mineral!, biomass: biomass!, ticks: seconds! * 60 })]
})))

/** The provisional R1 whole-item catalog. These costs also interpret saved counted receipts. */
export const COUNTED_GEAR_INGREDIENTS: Readonly<Record<string, Ingredients>> = Object.freeze(Object.fromEntries(
  Object.entries(GEAR_DEFINITIONS).map(([id, gear]) => [id, Object.freeze<Ingredients>(
    gear.kind === 'stabilizer' ? { mineral: 4, biomass: 2 }
      : gear.kind === 'suit' ? { mineral: 2, biomass: 2 }
      : gear.tier === 3 ? { mineral: 3, biomass: 2 }
      : gear.tier === 2 ? { mineral: 2, biomass: 1 }
      : gear.hazard === 'radiation' ? { mineral: 1 } : { mineral: 1, biomass: 1 },
  )]),
))

export interface ToolUpgradeRecipe {
  readonly id: string
  readonly ingredients: Ingredients
  readonly workUnitsPerTick: number
}

/** What the bench can restore. A module or a tool wears out for good. */
export const isRepairable = (definitionId: string) => ['suit', 'stabilizer'].includes(GEAR_DEFINITIONS[definitionId]?.kind ?? '')

/** The provisional R1 playtest repair and tool recipes. Stabilizers are repaired like suits. */
export const SUIT_REPAIR_RECIPE: CountedRepairRecipe = Object.freeze({ id: 'r1-playtest-mineral-repair-v1', itemId: 'mineral', hpPerItem: '1000/1' })
export const TOOL_UPGRADES: readonly ToolUpgradeRecipe[] = Object.freeze([
  Object.freeze({ id: 'r1-playtest-gathering-tool-v1', ingredients: Object.freeze({ mineral: 2 }), workUnitsPerTick: 24 }),
])

/** Work units of one tick of gathering. Tiredness and hunger slow it, rounded down to whole units. */
export const gatheringWork = (upgrades: number, miningUnits = BASE_MINING_WORK) =>
  Math.floor((TOOL_UPGRADES[upgrades - 1]?.workUnitsPerTick ?? BASE_MINING_WORK) * miningUnits / BASE_MINING_WORK)

/** The next upgrade after those already made. */
export function nextToolUpgrade(made: readonly string[]) {
  if (made.some((id, index) => TOOL_UPGRADES[index]?.id !== id)) throw Error('Invalid tool upgrades')
  return TOOL_UPGRADES[made.length]
}

interface Repair { readonly amount: string }
const ceil = (v: q.Exact) => Number((v[0] + v[1] - 1n) / v[1])
/** Paid energy of a repair in 1/60 J: 6,000 for each restored HP. */
export const repairCost = (repair: Repair) => ceil(q.mul(q.decode(repair.amount), q.decimal(6000)))
export const repairTicks = (repair: Repair) => Math.ceil(repairCost(repair) / BENCH_WATTS)

/** The last tick of a repair pays only the energy that remains. */
export function benchTickCost(job: { readonly remainingTicks: number; readonly repair?: Repair }): number {
  return !job.repair || job.remainingTicks > 1 ? BENCH_WATTS : repairCost(job.repair) - (repairTicks(job.repair) - 1) * BENCH_WATTS
}

export function validateRepairAmount(amount: string, initial: string): void {
  const hp = q.decode(amount), before = q.decode(initial)
  if (q.cmp(hp, q.ZERO) <= 0 || q.cmp(before, q.ZERO) < 0 || q.cmp(q.add(hp, before), q.decimal(1000)) > 0) throw Error('Invalid requested repair amount')
}

export const suitRepairIngredients = ({ amount }: Repair) => countedRepairIngredients(SUIT_REPAIR_RECIPE, amount)
