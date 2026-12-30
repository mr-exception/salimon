import { BadRequestException, Controller, Get, Inject, Param, Query, Res } from '@nestjs/common'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { GEAR_DEFINITIONS } from '../crafting/equipment'
import { decode, number } from '../crafting/exact'
import { resourceInventoryUsage, type ResourceInventory } from '../crafting/resourceInventory'
import { storedCargo } from '../ship/item-custody'
import { lockerStoreId } from '../ship/utility-locker'
import { Admin, adminFailure, available } from './access'
import { listQuery, missing, readOne, readPage, readRelated, recordId, startingWith, type AdminDatabase } from './read'
import { stored } from './reading'

type Response = Parameters<typeof available>[0]
type CargoShip = Parameters<typeof storedCargo>[0]
type Doc = Awaited<ReturnType<typeof readRelated>>[number]

/** The verified use of a container. A record that Core itself would refuse has none, instead of a wrong one. */
function loadOf(read: () => ResourceInventory) {
  try {
    const inventory = read()
    return { inventory, load: { ...resourceInventoryUsage(inventory, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG), capacityGrams: inventory.capacityGrams, capacitySlots: inventory.capacitySlots } }
  } catch { return undefined }
}

/** Counted items have no identity, only a number. Gear has one record for each piece. */
function contentsOf({ inventory: { items, equipment }, load }: NonNullable<ReturnType<typeof loadOf>>) {
  return {
    ...load,
    items: Object.entries(items).sort(([a], [b]) => a < b ? -1 : 1).map(([itemId, count]) => {
      const { name = itemId, gramsPerItem, stackSize } = WHOLE_ITEM_CATALOG[itemId]!
      return { itemId, name, count, gramsPerItem, grams: count * gramsPerItem, slots: Math.ceil(count / stackSize) }
    }),
    // A destroyed piece only keeps its identity from being used again.
    gear: (equipment?.instances ?? []).filter(({ location }) => location.kind !== 'destroyed').map(({ id, definitionId, remaining, location }) =>
      ({ id, definitionId, grams: GEAR_DEFINITIONS[definitionId]!.grams, condition: number(decode(remaining)), location: location.kind, suitId: location.kind === 'installed' ? location.suitId : null })),
  }
}

const characterFields = ['accountId', 'status', 'carried.revision', 'carried.inventory'], shipFields = ['shipId', 'regionId', 'revision', 'state.stores']
/** The containers of a character or a ship, in a fixed order. */
const carriedBy = (run: Doc) => [{ id: 'carried:' + run._id, kind: 'carried', verified: loadOf(() => (run.carried as { inventory: ResourceInventory }).inventory) }]
function storedIn(record: Doc) {
  const ship = record as unknown as CargoShip
  return Object.keys(ship.state?.stores ?? {}).sort().map(id => ({ id, kind: id === lockerStoreId(ship.shipId) ? 'locker' : 'cargo', verified: loadOf(() => storedCargo(ship, id).inventory) }))
}

/** What characters carry is in their run, and what ships store is in their custody record. So an inventory has the ID of its owner behind the kind of owner. */
export function inventoryReader(db: AdminDatabase) {
  const summary = (id: string, containers: ReturnType<typeof carriedBy>) => ({ id, containers: containers.map(({ id, kind, verified }) => ({ id, kind, load: stored(verified?.load) })) })
  const details = (containers: ReturnType<typeof carriedBy>) => containers.map(({ id, kind, verified }) => ({ id, kind, contents: stored(verified && contentsOf(verified)) }))
  const ownerOf = async (ids: readonly string[]) => new Map((await readRelated(db, 'character_ship_ownership', '_id', ids, ['runId'])).map(({ _id, runId }) => [_id, runId as string]))
  return {
    async list(query: unknown) {
      const owner = (query as { owner?: unknown } | undefined)?.owner ?? 'character'
      if (owner !== 'character' && owner !== 'ship') throw new BadRequestException(adminFailure)
      const characters = owner === 'character'
      const page = listQuery(query, 'inventories', { filters: ['owner', 'id'], sorts: { id: characters ? { field: '_id', direction: 1, unique: true } : { field: 'shipId', direction: 1 } } })
      const id = page.filters.id && startingWith(page.filters.id)
      if (characters) {
        // The dead keep only what no loot took. Their inventories are read one by one.
        const { items, nextCursor } = await readPage(db, 'characters', page, { status: 'alive', ...(id && { _id: id }) }, characterFields)
        return { items: items.map(run => ({ ...summary('character:' + run._id, carriedBy(run)), characterId: run._id, shipId: null })), nextCursor }
      }
      const { items, nextCursor } = await readPage(db, 'ship_custody', page, id ? { shipId: id } : {}, shipFields)
      const owners = await ownerOf(items.map(({ shipId }) => shipId as string))
      return { items: items.map(ship => ({ ...summary('ship:' + ship.shipId, storedIn(ship)), characterId: owners.get(ship.shipId as string) ?? null, shipId: ship.shipId })), nextCursor }
    },
    async one(id: string) {
      const [, kind, ownerId] = /^(character|ship):(.+)$/.exec(id) ?? []
      if (kind === 'character') {
        const run = await readOne(db, 'characters', { _id: ownerId }, characterFields)
        return run && { id, characterId: run._id, shipId: null, accountId: run.accountId, characterStatus: run.status, containers: details(carriedBy(run)) }
      }
      const ship = kind && await readOne(db, 'ship_custody', { shipId: ownerId }, shipFields)
      return ship ? { id, characterId: (await ownerOf([ownerId!])).get(ownerId!) ?? null, shipId: ownerId, accountId: null, characterStatus: null, containers: details(storedIn(ship)) } : null
    },
  }
}
export type InventoryReader = ReturnType<typeof inventoryReader>
export const INVENTORY_READER = Symbol('Admin inventory reader')

@Controller('admin/inventories')
export class AdminInventoriesController {
  constructor(@Inject(INVENTORY_READER) private readonly inventories: InventoryReader) {}

  @Get() @Admin('inventories.read')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.inventories.list(query))
  }

  @Get(':id') @Admin('inventories.read')
  async one(@Param('id') id: string, @Res({ passthrough: true }) response: Response) {
    const found = await available(response, () => this.inventories.one(recordId(id)))
    if (!found) throw missing()
    return found
  }
}
