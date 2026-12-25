import { functioningEquipment, GEAR_DEFINITIONS, type EquipmentState } from '../crafting/equipment'
import * as q from '../crafting/exact'
import type { ResourceInventory } from '../crafting/resourceInventory'
import { freshHazards, hazardRates, stepHazards, type HazardType, type ProtectionModule } from '../survival/hazards'
import type { SurvivalState } from '../survival/survival'
import type { Climate } from '../world/environment'

/** What the surroundings did to one character. All of it is checkpointed with the character. */
export interface Exposure {
  /** Buildup from 0 to 100 as reduced fractions. Absent while there is none. */
  readonly meters?: { readonly radiation: string; readonly poison: string }
  /** Durability left in modules that wore since their inventory was last committed. */
  readonly wear?: Readonly<Record<string, string>>
  /** What took health at the last tick. */
  readonly harm?: readonly HazardType[]
}

const unexposed = freshHazards().exposure
const spent = (meters: NonNullable<Exposure['meters']>) => meters.radiation === unexposed.radiation && meters.poison === unexposed.poison

const ratesOf = ({ temperatureC, radiation, toxicity }: Climate) => hazardRates([{ id: 'temperature', type: 'temperature', temperatureC },
  { id: 'radiation', type: 'radiation', intensity: radiation }, { id: 'poison', type: 'poison', intensity: toxicity }])
type Rates = ReturnType<typeof ratesOf>
/** Whether a place harms anyone without protection. The hazard rules count temperature from 24°C. */
export const hazardous = ({ temperatureC, radiation, toxicity }: Climate) => temperatureC !== 24 || radiation > 0 || toxicity > 0

/** Committed gear never changes in place, so its modules are only looked up once. */
const fitted = new WeakMap<EquipmentState, readonly ProtectionModule[]>()
function protection(equipment: EquipmentState | undefined): readonly ProtectionModule[] {
  if (!equipment) return []
  const known = fitted.get(equipment)
  if (known) return known
  const modules = functioningEquipment(equipment).map(({ id, definitionId, remaining }): ProtectionModule => {
    const { hazard, protection } = GEAR_DEFINITIONS[definitionId]!
    return { id, type: hazard!, protection, remaining }
  })
  fitted.set(equipment, modules)
  return modules
}

/** Durability only ever falls, so the lower of two records is the later one. */
const left = (committed: string, worn: string | undefined) => worn !== undefined && q.cmp(q.decode(worn), q.decode(committed)) < 0 ? worn : committed

/** One tick of one character in its surroundings. It takes the health from `survival` and says what is new. */
function suffer(before: Exposure, rates: Rates, equipment: EquipmentState | undefined, survival: SurvivalState): Exposure {
  const modules = protection(equipment).map(module => ({ ...module, remaining: left(module.remaining, before.wear?.[module.id]) }))
    .filter(({ remaining }) => remaining !== '0/1')
  const { state, events } = stepHazards({ version: 1, exposure: before.meters ?? unexposed, modules }, rates, survival)
  const worn = state.modules.filter(({ remaining }, index) => remaining !== modules[index]!.remaining)
  const wear = worn.length ? { ...before.wear, ...Object.fromEntries(worn.map(({ id, remaining }) => [id, remaining])) } : before.wear
  const harm = events.filter(({ damage }) => damage !== '0/1').map(({ type }) => type)
  return { ...(!spent(state.exposure) && { meters: state.exposure }), ...(wear && { wear }), ...(harm.length && { harm }) }
}

/** Exposure of one character at one place, to run inside its survival tick. It returns nothing while there is nothing to do. */
export function exposeTo(climate: Climate, before: Exposure = {}, equipment?: EquipmentState) {
  if (!before.meters && !before.harm && !hazardous(climate)) return undefined
  const rates = ratesOf(climate)
  let after = before
  return {
    /** Returns whether health was lost, which also stops natural recovery. */
    damage(survival: SurvivalState) {
      after = suffer(before, rates, equipment, survival)
      return Boolean(after.harm)
    },
    after: () => after,
  }
}

/** Put the wear since the last commit into an inventory. A module without durability is gone for good. */
export function wornInventory(inventory: ResourceInventory, wear: Exposure['wear']): ResourceInventory {
  const { equipment } = inventory
  if (!equipment || !wear) return inventory
  let changed = false
  const instances = equipment.instances.map(gear => {
    const remaining = left(gear.remaining, wear[gear.id])
    if (remaining === gear.remaining) return gear
    changed = true
    return { ...gear, remaining, ...(remaining === '0/1' && { location: { kind: 'destroyed' as const } }) }
  })
  return changed ? { ...inventory, equipment: { ...equipment, instances } } : inventory
}

/** Forget wear that a committed inventory already holds. */
export function unsettled({ wear, ...rest }: Exposure, { equipment }: ResourceInventory): Exposure {
  const open = Object.entries(wear ?? {}).filter(([id, remaining]) => {
    const gear = equipment?.instances.find(entry => entry.id === id)
    return gear && left(gear.remaining, remaining) !== gear.remaining
  })
  return { ...rest, ...(open.length && { wear: Object.fromEntries(open) }) }
}
