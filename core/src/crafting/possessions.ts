import { equipmentMass, validateEquipment } from './equipment.ts'
import { resourceInventoryUsage, type CountItemCatalog, type ResourceCatalog, type ResourceInventory } from './resourceInventory.ts'

/** Separate everything a character physically carries from the emptied inventory. No item class is exempt. */
export function partitionCharacterPossessions(inventory: ResourceInventory, resources: ResourceCatalog, counted: CountItemCatalog) {
  if (Object.keys(inventory.quantities).length) throw Error('Lifecycle custody requires whole-item counts')
  const equipment = inventory.equipment && validateEquipment(inventory.equipment)
  const ordinaryUsage = resourceInventoryUsage(inventory, resources, counted)
  const gearUsage = equipment && equipmentMass(equipment)
  // Ship storage and bench reservations are outside character custody.
  if (gearUsage?.storedGrams) throw Error('Character custody contains stored equipment')
  const grams = ordinaryUsage.grams + (gearUsage?.equippedGrams ?? 0)
  if (!Number.isSafeInteger(grams)) throw Error('Character possessions exceed exact mass range')
  const { capacityGrams, capacitySlots } = inventory
  const emptied: ResourceInventory = { capacityGrams, capacitySlots, quantities: {}, items: {},
    ...(equipment && { equipment: { ...equipment, instances: equipment.instances.filter(item => item.location.kind === 'destroyed') } }) }
  const recoverable = { items: { ...inventory.items },
    equipment: equipment?.instances.filter(item => item.location.kind !== 'destroyed') ?? [], grams }
  return { emptied, recoverable, slots: ordinaryUsage.slots }
}

export function resolvePossessions(inventory: ResourceInventory, event: 'safe-logout' | 'unsafe-logout' | 'transfer' | 'death',
  resources: ResourceCatalog, counted: CountItemCatalog) {
  const { emptied, recoverable } = partitionCharacterPossessions(inventory, resources, counted)
  switch (event) {
    case 'safe-logout':
      return { retained: structuredClone(inventory), loot: null }
    case 'unsafe-logout':
    case 'transfer':
    case 'death':
      return { retained: emptied, loot: recoverable }
  }
  throw Error('Invalid lifecycle possession event')
}
