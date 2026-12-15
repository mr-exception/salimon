import { GEAR_DEFINITIONS } from '../equipment.ts'
import { BENCH_INPUT_ID } from '../gearBench.ts'
import { RESOURCE_CATALOG } from '../resourceCatalog.ts'
import { resourceInventoryUsage } from '../resourceInventory.ts'
import { decodeResourceSave } from '../resourceSave.ts'
import { FABRICATOR_INPUT_ID } from '../scoutFabricator.ts'
import { SCOUT_CORE_FUEL_ID } from '../scoutEnergyCore.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from '../scoutResourceContainer.ts'
import type { TopDownState } from '../topDownRuntime.ts'
import { integer, type ItemCatalog } from './ledger.ts'

type Scope = 'player' | 'store' | 'source'
type BalanceBlocker = 'missing-item' | 'not-stackable' | 'not-fuel' | 'remainder'
type LocationBlocker = 'weight-capacity' | 'slot-capacity' | 'storage-slots-unset' |
  'legacy-machine-stock' | 'core-in-progress' | 'machine-work' | 'source-work'
type Blocker =
  | { reason: BalanceBlocker; scope: Scope; id: string; material: string }
  | { reason: LocationBlocker; scope: Scope; id: string }
  | { reason: 'existing-item-definition'; scope: 'player'; id: string; material: string }

interface LocationInput {
  scope: Scope
  id: string
  shipId?: string
  quantities: Readonly<Record<string, number>>
  baseGrams?: bigint
  baseSlots?: bigint
  gramsMax?: number
  slotsMax?: number
}

/** Plan from the real legacy decoder, using only a caller-supplied R1 catalog.
 * All counts are projections. The validated legacy state remains available
 * for custody/history, and no result is a writable R1 save. */
export function planLegacyInventory(raw: string, world: TopDownState, catalog: ItemCatalog, storageSlots?: number) {
  if (storageSlots !== undefined) integer(storageSlots, 0)
  const legacy = decodeResourceSave(raw, world)
  const blockers: Blocker[] = []
  const playerUsage = resourceInventoryUsage({ ...legacy.inventory, quantities: {} }, RESOURCE_CATALOG, legacy.itemDefinitions)
  for (const id of Object.keys(legacy.inventory.items)) {
    const old = legacy.itemDefinitions[id]!
    const item = catalog.find(id)
    if (!item || item.unique || item.unitGrams !== old.gramsPerItem || item.stackLimit !== old.stackSize) {
      blockers.push({ reason: 'existing-item-definition', scope: 'player', id: 'player', material: id })
    }
  }
  for (const id of new Set(legacy.inventory.equipment?.instances.map(gear => gear.definitionId))) {
    const item = catalog.find(id)
    if (!item?.unique || item.unitGrams !== GEAR_DEFINITIONS[id]!.grams) {
      blockers.push({ reason: 'existing-item-definition', scope: 'player', id: 'player', material: id })
    }
  }

  const inputs: LocationInput[] = [{
    scope: 'player', id: 'player', quantities: legacy.inventory.quantities,
    baseGrams: BigInt(playerUsage.grams), baseSlots: BigInt(playerUsage.slots),
    gramsMax: legacy.inventory.capacityGrams, slotsMax: legacy.inventory.capacitySlots,
  }]
  for (const store of Object.values(legacy.stores)) {
    const core = store.id === SCOUT_CORE_FUEL_ID
    const storage = store.id === SCOUT_RESOURCE_CONTAINER_ID
    const stocked = Object.keys(store.quantities).length > 0
    inputs.push({
      scope: 'store', id: store.id, shipId: store.shipId, quantities: store.quantities,
      gramsMax: storage ? store.capacityGrams : undefined, slotsMax: core ? 5 : storage ? storageSlots : undefined,
    })
    if (stocked && storage && storageSlots === undefined) {
      blockers.push({ reason: 'storage-slots-unset', scope: 'store', id: store.id })
    }
    if (stocked && !storage && !core) blockers.push({ reason: 'legacy-machine-stock', scope: 'store', id: store.id })
  }
  if (legacy.core.conversionBudgetJ60 !== 0) {
    blockers.push({ reason: 'core-in-progress', scope: 'store', id: SCOUT_CORE_FUEL_ID })
  }
  if (legacy.fabricator.job || legacy.fabricator.tray) blockers.push({ reason: 'machine-work', scope: 'store', id: FABRICATOR_INPUT_ID })
  if (legacy.bench.job || legacy.bench.tray) blockers.push({ reason: 'machine-work', scope: 'store', id: BENCH_INPUT_ID })
  for (const source of Object.values(legacy.sources)) {
    inputs.push({ scope: 'source', id: source.id, quantities: { [source.resourceId]: source.remainingGrams } })
    if (legacy.miningWork[source.id]) blockers.push({ reason: 'source-work', scope: 'source', id: source.id })
  }

  const locations = inputs.map(({ scope, id, shipId, quantities, gramsMax, slotsMax, baseGrams = 0n, baseSlots = 0n }) => {
    let grams = baseGrams, slots = baseSlots, complete = true
    const balances = Object.entries(quantities).map(([material, quantity]) => {
      const originalGrams = BigInt(quantity)
      grams += originalGrams
      const item = catalog.find(material)
      const reason = item?.unique ? 'not-stackable' :
        item && id === SCOUT_CORE_FUEL_ID && item.yieldJoules === undefined ? 'not-fuel' : undefined
      if (reason || !item) {
        // A depleted source still preserves its material identity but has no stock to allocate.
        if (originalGrams) {
          blockers.push({ reason: reason ?? 'missing-item', scope, id, material })
          complete = false
        }
        return { material, originalGrams, projection: null }
      }
      const unitGrams = BigInt(item.unitGrams)
      const stackLimit = id === SCOUT_CORE_FUEL_ID ? 1n : BigInt(item.stackLimit)
      const wholeUnits = originalGrams / unitGrams
      const remainderGrams = originalGrams % unitGrams
      slots += (wholeUnits + stackLimit - 1n) / stackLimit
      if (remainderGrams) blockers.push({ reason: 'remainder', scope, id, material })
      return { material, originalGrams, projection: { unitGrams, stackLimit, wholeUnits, remainderGrams } }
    })
    if (gramsMax !== undefined && grams > BigInt(gramsMax)) blockers.push({ reason: 'weight-capacity', scope, id })
    if (slotsMax !== undefined && slots > BigInt(slotsMax)) blockers.push({ reason: 'slot-capacity', scope, id })
    // Slot use covers projected whole items and existing carried items.
    // Remainder disposition and any resulting capacity cost are undecided.
    return { scope, id, shipId, balances, grams, wholeItemSlots: scope === 'source' || !complete ? null : slots }
  })
  return { source: { original: raw, revision: legacy.revision }, legacy, locations, blockers }
}

export type LegacyInventoryPlan = ReturnType<typeof planLegacyInventory>

/** A future writer must make this check inside its exclusive publish boundary. */
export function matchesLegacyInventorySource(plan: Pick<LegacyInventoryPlan, 'source'>, raw: string, revision: number) {
  return plan.source.original === raw && plan.source.revision === revision
}
