import type { EquipmentState, GearInstance } from './equipment.ts'
import type { ResourceInventory } from './resourceInventory.ts'

const generationOf = (gear: readonly GearInstance[]) => Math.max(0, ...gear.map(({ id }) => Number(id.split(':')[1])))

/** Whether an inventory holds nothing worn or reserved, as a storage container must. */
export const onlyLooseGear = ({ equipment }: Pick<ResourceInventory, 'equipment'>) =>
  !equipment?.instances.some(({ location }) => location.kind !== 'inventory' && location.kind !== 'installed')

/** Take one loose instance out of an inventory. A suit always brings its installed modules. */
export function withdrawGear(inventory: ResourceInventory, gearId: string) {
  const { equipment } = inventory
  const root = equipment?.instances.find(({ id, location }) => id === gearId && location.kind === 'inventory')
  if (!equipment || !root) throw Error('Equipment is not carried loose here')
  const gear = [root, ...equipment.instances.filter(({ location }) => location.kind === 'installed' && location.suitId === gearId)]
  return { gear, inventory: { ...inventory, equipment: { ...equipment, instances: equipment.instances.filter(entry => !gear.includes(entry)) } } }
}

/** Put a withdrawn instance and its modules into an inventory. The caller checks the resulting capacity. */
export function depositGear(inventory: ResourceInventory, gear: readonly GearInstance[]): ResourceInventory {
  const equipment: EquipmentState = inventory.equipment ?? { version: 1, generation: 0, instances: [] }
  return { ...inventory, equipment: { ...equipment, generation: Math.max(equipment.generation, generationOf(gear)),
    instances: [...equipment.instances, ...gear] } }
}
