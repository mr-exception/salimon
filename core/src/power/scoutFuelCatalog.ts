import { WHOLE_ITEM_CATALOG } from '../crafting/catalog.ts'

export const SCOUT_FUEL_CATALOG_VERSION = 'scout-fuel:r1-playtest-v1'
export const SCOUT_FUEL_YIELD_J = Object.freeze({ mineral: 500_000, biomass: 1_000_000 })
export const scoutCountedFuelCatalog = {
  get(itemId: string) {
    if (!Object.hasOwn(SCOUT_FUEL_YIELD_J, itemId)) throw Error('Item is not eligible Core fuel')
    const id = itemId as keyof typeof SCOUT_FUEL_YIELD_J
    return { unique: false, unitGrams: WHOLE_ITEM_CATALOG[id]!.gramsPerItem, yieldJoules: SCOUT_FUEL_YIELD_J[id] }
  },
}
