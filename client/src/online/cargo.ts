import type { CargoView, GearView } from '../../../core/src/gameplay-network/protocol.ts'
import { WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { gearName } from '../../../core/src/crafting/equipment.ts'
import type { ResourceInventory } from '../../../core/src/crafting/resourceInventory.ts'

export const itemName = (id: string) => WHOLE_ITEM_CATALOG[id]?.name ?? id
export { gearName }

export const looseGear = ({ gear = [] }: Pick<CargoView, 'gear'>): readonly GearView[] => gear.filter(({ location }) => location.kind === 'inventory')

/** A shown load as the shared rules read it. Panels only use it to explain a refusal before asking. */
export function inventoryOf({ items, capacityGrams, capacitySlots, gear = [] }: CargoView): ResourceInventory {
  return { items, quantities: {}, capacityGrams, capacitySlots, equipment: { version: 1, instances: gear,
    generation: Math.max(0, ...gear.map(({ id }) => Number(id.split(':')[1]))) } }
}

/** Shared rule messages that need plainer words. */
const plain: Readonly<Record<string, string>> = {
  'Inventory exceeds its capacity': 'This does not fit. There is too little weight or too few slots left.',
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
