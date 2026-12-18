import { registerPrimaryItems } from './primaryItems.ts'
import { registerCountItems } from './resourceInventory.ts'
import { FABRICATOR_ITEMS } from './scoutFabricator.ts'

export const RESOURCE_CATALOG = {
  mineral: { name: 'Banded mineral' },
  biomass: { name: 'Plate biomass' },
} as const

export const WHOLE_ITEM_CATALOG = registerCountItems({
  ...FABRICATOR_ITEMS,
  mineral: { name: RESOURCE_CATALOG.mineral.name, gramsPerItem: 1_000, stackSize: 5 },
  biomass: { name: RESOURCE_CATALOG.biomass.name, gramsPerItem: 500, stackSize: 10 },
})

// D1 defines the policy but authorizes no primary item content.
export const PRIMARY_ITEM_CATALOG = registerPrimaryItems({}, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
