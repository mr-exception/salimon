import type { CargoView, GearView, TradeSideView } from '../../../core/src/gameplay-network/protocol.ts'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { GEAR_DEFINITIONS, gearName } from '../../../core/src/crafting/equipment.ts'
import * as q from '../../../core/src/crafting/exact.ts'
import { exchange } from '../../../core/src/crafting/exchange.ts'
import { resourceInventoryUsage, type ResourceInventory } from '../../../core/src/crafting/resourceInventory.ts'

export const itemName = (id: string) => WHOLE_ITEM_CATALOG[id]?.name ?? id
export { gearName }
/** The short name of a module where its art already shows what it is. */
export const moduleName = (definitionId: string) => gearName(definitionId).replace(' module · Tier ', ' T')

export const looseGear = ({ gear = [] }: Pick<CargoView, 'gear'>): readonly GearView[] => gear.filter(({ location }) => location.kind === 'inventory')

export const isSuit = ({ definitionId }: Pick<GearView, 'definitionId'>) => GEAR_DEFINITIONS[definitionId]?.kind === 'suit'
export const isStabilizer = ({ definitionId }: Pick<GearView, 'definitionId'>) => GEAR_DEFINITIONS[definitionId]?.kind === 'stabilizer'
/** Rounded down, so only undamaged gear shows full condition. */
export const wholeHp = (remaining: string) => Math.floor(q.number(q.decode(remaining)))
/** Less than one HP is left of a suit that shows none and is not destroyed yet. */
export const isDestroyed = ({ remaining }: Pick<GearView, 'remaining'>) => q.cmp(q.decode(remaining), q.ZERO) === 0
/** How urgent the wear of a module is. */
export function wearOf({ remaining }: Pick<GearView, 'remaining'>) {
  const share = wholeHp(remaining) / 1000
  return share > .2 ? undefined : share > .05 ? 'advisory' as const : 'warning' as const
}
export const durabilityText = (remaining: string) => `${wholeHp(remaining)} / 1000 HP`

/** A shown load as the shared rules read it. Panels only use it to explain a refusal before asking. */
export function inventoryOf({ items, capacityGrams, capacitySlots, gear = [] }: CargoView): ResourceInventory {
  return { items, quantities: {}, capacityGrams, capacitySlots, equipment: { version: 1, instances: gear,
    generation: Math.max(0, ...gear.map(({ id }) => Number(id.split(':')[1]))) } }
}

/** Weight and slots of the character's load once both offers changed hands, by the rules of Core. They can be more than it can carry. */
export function loadAfterTrade(cargo: CargoView, own: TradeSideView, other: TradeSideView) {
  const unlimited = { capacityGrams: Number.MAX_SAFE_INTEGER, capacitySlots: Number.MAX_SAFE_INTEGER }
  const offerOf = (side: TradeSideView) => ({ items: side.items, gear: looseGear(side).map(({ id }) => id) })
  // Of the other load only the offer is known, and nothing else matters here.
  const [after] = exchange([inventoryOf({ ...cargo, ...unlimited }), inventoryOf({ ...cargo, ...unlimited, items: other.items, gear: other.gear ?? [] })], [offerOf(own), offerOf(other)])
  return resourceInventoryUsage(after, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
}

/** Shared rule messages that need plainer words. */
const plain: Readonly<Record<string, string>> = {
  'Inventory exceeds its capacity': 'This does not fit. There is too little weight or too few slots left.',
  'Aliased equipment slot': 'That slot is occupied. Remove its module first.',
}

/** Why the shared rules would refuse a change, if they would. */
export function denialOf(change: () => unknown): string | undefined {
  try {
    change()
    return undefined
  } catch (error) {
    const { message } = error as Error
    return plain[message] ?? message
  }
}
