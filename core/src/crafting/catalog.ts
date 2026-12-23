import { registerCountItems } from './resourceInventory.ts'
import { FABRICATOR_ITEMS, RATION_ID } from './scoutFabricator.ts'

export const RESOURCE_CATALOG = {
  mineral: { name: 'Banded mineral' },
  biomass: { name: 'Plate biomass' },
} as const

export const WHOLE_ITEM_CATALOG = registerCountItems({
  ...FABRICATOR_ITEMS,
  mineral: { name: RESOURCE_CATALOG.mineral.name, gramsPerItem: 1_000, stackSize: 5 },
  biomass: { name: RESOURCE_CATALOG.biomass.name, gramsPerItem: 500, stackSize: 10 },
  [RATION_ID]: { name: 'Ration', gramsPerItem: 500, stackSize: 10 },
})
