import { GEAR_DEFINITIONS, gearName } from '../equipment.ts'
import { WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { ItemCatalog } from './ledger.ts'

/** Everything that Scout Storage and a character can hold, in the online and in the local game. */
export const shipItemCatalog = new ItemCatalog([
  ...Object.entries(WHOLE_ITEM_CATALOG).map(([id, meta]) => ({
    id, name: meta.name, unitGrams: meta.gramsPerItem, stackLimit: meta.stackSize, unique: false,
  })),
  ...Object.entries(GEAR_DEFINITIONS).map(([id, meta]) => ({
    id, name: gearName(id), unitGrams: meta.grams, stackLimit: 1, unique: true,
  })),
])
