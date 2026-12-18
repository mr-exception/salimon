import type { ClientSession, Db } from 'mongodb'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { exactCraftingCounts, reserveCraftingStock, type CraftingStore, type CraftingStoreDefinition } from '../crafting/craftingSources'
import { addCountItem, removeCountItem, resourceInventoryUsage, type ResourceInventory } from '../crafting/resourceInventory'
import { claimFabricatorOutput, FABRICATOR_GRAMS, FABRICATOR_RECIPE_ID, FABRICATOR_INPUT_ID,
  startCountedFabricator, validateFabricator, type FabricatorState } from '../crafting/scoutFabricator'
import { coreFuelMass, decodeCoreFuelQueue, encodeCoreFuelQueue, loadCoreFuel, takeWaitingCoreFuel } from '../power/coreFuelQueue'
import { SCOUT_FUEL_CATALOG_VERSION, scoutCountedFuelCatalog } from '../power/scoutFuelCatalog'
import type { CharacterBinding } from './character-custody'
import { ShipCommandBoundary, type CoreFuelIntent } from './command-boundary'
import type { FabricatorFunding } from './fabricator-settlement'

export interface FabricatorCustody {
  readonly shipId: string
  readonly funding?: FabricatorFunding
  readonly fabricator: FabricatorState
  readonly stores: Readonly<Record<string, CraftingStore>>
}

type Tick = { readonly fence: number; readonly tick: string }
type Ports<T extends Tick> = Extract<ConstructorParameters<typeof ShipCommandBoundary<FabricatorCustody, T, ResourceInventory>>[2],
  { characterCustody: unknown }>

/** Internal counted command composition. Verified ticking and reach are supplied by the owner. */
export function openFabricatorBoundary<T extends Tick>(db: Db, regionId: string, shipId: string,
  definitions: Readonly<Record<string, CraftingStoreDefinition>>,
  ports: Pick<Ports<T>, 'resolveSession' | 'checkTick'> & Pick<Ports<T>['characterCustody'], 'authorizeInteraction'> & {
    readonly authorizeFuelInteraction?: (binding: CharacterBinding, intent: CoreFuelIntent, tick: T, session: ClientSession) => Promise<boolean>
  },
) {
  const stores = structuredClone(definitions)
  if (Object.hasOwn(stores, FABRICATOR_INPUT_ID) ||
      Object.values(stores).some(store => store.shipId !== shipId || store.capacitySlots === undefined)) {
    throw Error('Invalid counted Fabricator store definitions')
  }
  const materials = exactCraftingCounts({ mineral: FABRICATOR_GRAMS }, WHOLE_ITEM_CATALOG)
  function grams(inventory: ResourceInventory) {
    if (Object.keys(inventory.quantities).length) throw Error('Fabricator custody requires counted stock')
    return resourceInventoryUsage(inventory, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG).grams
  }
  // Only the acting character, these ship stores, and the Fabricator can change.
  function mass(state: FabricatorCustody, inventory: ResourceInventory) {
    const f = validateFabricator(state.fabricator)
    if (state.shipId !== shipId || Object.keys(state.stores).length !== Object.keys(stores).length) {
      throw Error('Invalid Fabricator ship custody')
    }
    let total = grams(inventory) + (f.job?.reservedGrams ?? 0) + (f.tray ? FABRICATOR_GRAMS * f.tray.count : 0)
    for (const [id, definition] of Object.entries(stores)) {
      const saved = Object.hasOwn(state.stores, id) ? state.stores[id] : undefined
      if (!saved?.items || saved.id !== id || saved.shipId !== shipId || saved.capacityGrams !== definition.capacityGrams ||
          saved.capacitySlots !== definition.capacitySlots) throw Error('Invalid Fabricator store custody')
      total += grams({ ...saved, items: saved.items, capacitySlots: definition.capacitySlots! })
    }
    if (!Number.isSafeInteger(total)) throw Error('Invalid Fabricator custody mass')
    return total
  }
  return new ShipCommandBoundary<FabricatorCustody, T, ResourceInventory>(db, regionId, {
    resolveSession: ports.resolveSession,
    checkTick: ports.checkTick,
    characterCustody: {
      authorizeInteraction: (binding, intent, tick, session) => {
        if (binding.shipId !== shipId) return Promise.resolve(false)
        if (intent.machine === 'core') return ports.authorizeFuelInteraction?.(binding, intent, tick, session) ?? Promise.resolve(false)
        return intent.machine === 'fabricator' ? ports.authorizeInteraction(binding, intent, tick, session) : Promise.resolve(false)
      },
      validateInventory: grams,
      transition: (state, carried, intent, access, tick) => {
        if (state.funding && (state.funding.clock?.fence !== tick.fence || state.funding.clock.tick !== tick.tick)) {
          throw Error('Counted machine command requires the current settled clock')
        }
        if (intent.machine === 'core') {
          const funding = state.funding
          const fuel = funding?.fuel
          if (!funding || fuel?.catalogVersion !== SCOUT_FUEL_CATALOG_VERSION) throw Error('Counted Core not provisioned')
          const queue = decodeCoreFuelQueue(scoutCountedFuelCatalog, fuel.queue)
          const taken = intent.kind === 'take' ? takeWaitingCoreFuel(scoutCountedFuelCatalog, queue, intent.slot) : undefined
          const next = intent.kind === 'load' ? loadCoreFuel(scoutCountedFuelCatalog, queue, intent.slot, intent.itemId) : taken!.queue
          const inventory = intent.kind === 'load'
            ? removeCountItem(carried, intent.itemId, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
            : addCountItem(carried, taken!.itemId, 1, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
          const openingMass = coreFuelMass(scoutCountedFuelCatalog, queue)
          const closingMass = coreFuelMass(scoutCountedFuelCatalog, next)
          if (BigInt(grams(carried)) + openingMass.waitingGrams !== BigInt(grams(inventory)) + closingMass.waitingGrams ||
              openingMass.activeInputGrams !== closingMass.activeInputGrams) throw Error('Core fuel transfer mass changed')
          return { state: { ...state, funding: { ...funding, fuel: { ...fuel, queue: encodeCoreFuelQueue(next) } } }, inventory }
        }
        const before = mass(state, carried)
        let nextState: FabricatorCustody
        let inventory: ResourceInventory
        if (intent.kind === 'claim') {
          const claimed = claimFabricatorOutput(state.fabricator, carried, intent.jobId, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
          inventory = claimed.inventory
          nextState = { ...state, fabricator: claimed.fabricator }
        } else {
          if (intent.recipeId !== FABRICATOR_RECIPE_ID) throw Error('Unknown Fabricator recipe')
          const reserved = reserveCraftingStock({ inventory: carried, stores: state.stores }, stores,
            { shipId, authorizedContainerIds: new Set(access.authorizedContainerIds) }, materials, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
          inventory = reserved.inventory
          nextState = { ...state, stores: reserved.stores,
            fabricator: startCountedFabricator(state.fabricator, intent.recipeId, reserved.reservedGrams) }
        }
        if (mass(nextState, inventory) !== before) throw Error('Fabricator custody mass changed')
        return { state: nextState, inventory }
      },
    },
  })
}
