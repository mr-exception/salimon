import { WHOLE_ITEM_CATALOG } from '../crafting/catalog.ts'

/** Yields of the browser playtest. Live Scouts used them before the approved balance. */
export const PLAYTEST_FUEL_CATALOG_VERSION = 'scout-fuel:r1-playtest-v1'
/** Approved with the starter Scout balance. */
export const SCOUT_FUEL_CATALOG_VERSION = 'scout-fuel:v2'

const yieldsJ = {
  [PLAYTEST_FUEL_CATALOG_VERSION]: { mineral: 500_000, biomass: 1_000_000 },
  [SCOUT_FUEL_CATALOG_VERSION]: { mineral: 500_000_000, biomass: 1_000_000_000 },
} as const
export type FuelCatalogVersion = keyof typeof yieldsJ

/** The yields that stored fuel was loaded under. */
export function scoutFuelCatalog(version: FuelCatalogVersion) {
  if (!Object.hasOwn(yieldsJ, version)) throw Error('Unknown Core fuel catalog')
  const yields = yieldsJ[version]
  return {
    get(itemId: string) {
      if (!Object.hasOwn(yields, itemId)) throw Error('Item is not eligible Core fuel')
      const id = itemId as keyof typeof yields
      return { unique: false, unitGrams: WHOLE_ITEM_CATALOG[id]!.gramsPerItem, yieldJoules: yields[id] }
    },
  }
}
