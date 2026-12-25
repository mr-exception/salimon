import { WHOLE_ITEM_CATALOG } from './catalog.ts'
import { ingredientGrams, type Ingredients } from './counted-maintenance.ts'
import { GEAR_DEFINITIONS, type GearInstance } from './equipment.ts'
import * as q from './exact.ts'
import { benchTickCost, COUNTED_GEAR_INGREDIENTS, GEAR_RECIPES, isRepairable, repairTicks, suitRepairIngredients, validateRepairAmount } from './gear-recipes.ts'

export const SUIT_REPAIR_ID = 'repair'

export interface GearJob {
  readonly id: number
  readonly recipeId: string
  readonly reservedGrams: number
  readonly remainingTicks: number
  readonly powerPaused: boolean
  /** The suit or stabilizer under repair, with a suit's modules, unchanged until the whole job is paid. */
  readonly repair?: { readonly amount: string; readonly gear: readonly GearInstance[] }
}

/** One ship's bench. It holds a suit under repair and finished gear until someone claims it. */
export interface GearBench {
  readonly started: number
  readonly completed: number
  readonly claimed: number
  readonly job: GearJob | null
  readonly tray: { readonly jobId: number; readonly recipeId: string; readonly gear: readonly GearInstance[] } | null
}

export const freshGearBench = (): GearBench => ({ started: 0, completed: 0, claimed: 0, job: null, tray: null })
export const gearGrams = (gear: readonly GearInstance[]) =>
  gear.reduce((grams, { definitionId }) => grams + GEAR_DEFINITIONS[definitionId]!.grams, 0)
export const benchGrams = ({ job, tray }: GearBench) =>
  (job?.reservedGrams ?? 0) + gearGrams(job?.repair?.gear ?? []) + gearGrams(tray?.gear ?? [])

export const gearJobTicks = ({ recipeId, repair }: Pick<GearJob, 'recipeId' | 'repair'>) =>
  repair ? repairTicks(repair) : GEAR_RECIPES[recipeId]!.ticks
const known = (recipeId: string, gear: readonly GearInstance[] | undefined) => recipeId === SUIT_REPAIR_ID
  ? gear?.[0] !== undefined && isRepairable(gear[0].definitionId) : Object.hasOwn(GEAR_RECIPES, recipeId)

export function validateGearBench(bench: GearBench): GearBench {
  const { started, completed, claimed, job, tray } = bench
  if (![started, completed, claimed].every(count => Number.isSafeInteger(count) && count >= 0) ||
      started - completed !== (job ? 1 : 0) || completed - claimed !== (tray ? 1 : 0) || job && tray ||
      job && (job.id !== started || !known(job.recipeId, job.repair?.gear) || (job.recipeId === SUIT_REPAIR_ID) !== (job.repair !== undefined) ||
        job.reservedGrams !== ingredientsGrams(jobIngredients(job)) ||
        !Number.isSafeInteger(job.remainingTicks) || job.remainingTicks < 1 || job.remainingTicks > gearJobTicks(job)) ||
      tray && (tray.jobId !== completed || !known(tray.recipeId, tray.gear) || !tray.gear.length)) throw Error('Invalid gear bench')
  return bench
}

const jobIngredients = ({ recipeId, repair }: Pick<GearJob, 'recipeId' | 'repair'>): Ingredients =>
  repair ? suitRepairIngredients(repair) : COUNTED_GEAR_INGREDIENTS[recipeId]!
const ingredientsGrams = (ingredients: Ingredients) => Object.entries(ingredients)
  .reduce((grams, [id, count]) => grams + ingredientGrams(id, count, WHOLE_ITEM_CATALOG), 0)

export function gearIngredients(recipeId: string): Ingredients {
  if (!Object.hasOwn(COUNTED_GEAR_INGREDIENTS, recipeId)) throw Error('Unknown bench recipe')
  return COUNTED_GEAR_INGREDIENTS[recipeId]!
}

/** Begin a craft, or the repair of a withdrawn suit, whose ingredients are already reserved. */
export function startGearJob(bench: GearBench, recipeId: string, reservedGrams: number, repair?: GearJob['repair']): GearBench {
  if (bench.job || bench.tray) throw Error('Bench job or output tray occupied')
  if (repair) validateRepairAmount(repair.amount, repair.gear[0]!.remaining)
  const id = bench.started + 1
  return validateGearBench({ ...bench, started: id, job: { id, recipeId, reservedGrams, powerPaused: false,
    remainingTicks: gearJobTicks({ recipeId, repair }), ...(repair && { repair }) } })
}

/** Advance one tick if it is paid in full. `gearId` names what this ship's job makes. */
export function stepGearBench(bench: GearBench, paid: number, gearId: (jobId: number) => string): GearBench {
  const { job } = bench
  if (!job) return bench
  if (paid !== 0 && paid !== benchTickCost(job)) throw Error('Invalid bench power receipt')
  if (!paid) return job.powerPaused ? bench : { ...bench, job: { ...job, powerPaused: true } }
  if (job.remainingTicks > 1) return { ...bench, job: { ...job, remainingTicks: job.remainingTicks - 1, powerPaused: false } }
  const { id, recipeId, repair } = job
  const gear: readonly GearInstance[] = repair
    ? repair.gear.map((entry, index) => index ? entry : { ...entry, remaining: q.encode(q.add(q.decode(entry.remaining), q.decode(repair.amount))) })
    : [{ id: gearId(id), definitionId: recipeId, remaining: '1000/1', location: { kind: 'inventory' } }]
  return { ...bench, completed: id, job: null, tray: { jobId: id, recipeId, gear } }
}

export function claimGear(bench: GearBench, jobId: number) {
  const { tray } = bench
  if (tray?.jobId !== jobId) throw Error('Stale bench claim')
  return { gear: tray.gear, bench: { ...bench, claimed: jobId, tray: null } }
}
