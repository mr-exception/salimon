import { equipmentMass, GEAR_DEFINITIONS, validateEquipment } from './equipment.ts'
import { resourceInventoryUsage, type CountItemCatalog, type ResourceCatalog, type ResourceInventory } from './resourceInventory.ts'

interface PrimaryItemDefinition {
  readonly classification: 'primary'
  readonly name: string
}

export interface PrimaryItemInstance {
  readonly id: string
  readonly definitionId: string
  readonly runId: string
}

export interface PrimaryItemCatalog {
  readonly has: (definitionId: string) => boolean
}

export function registerPrimaryItems(definitions: Readonly<Record<string, PrimaryItemDefinition>>,
  resources: ResourceCatalog, counted: CountItemCatalog): PrimaryItemCatalog {
  const ids = new Set<string>()
  for (const [id, definition] of Object.entries(definitions)) {
    if (!id || !definition || Object.keys(definition).length !== 2 ||
        !Object.hasOwn(definition, 'classification') || !Object.hasOwn(definition, 'name') ||
        definition.classification !== 'primary' || typeof definition.name !== 'string' || !definition.name.trim() ||
        [resources, counted, GEAR_DEFINITIONS].some(catalog => Object.hasOwn(catalog, id))) {
      throw Error('Invalid or overlapping primary item definition')
    }
    ids.add(id)
  }
  return Object.freeze({ has: (id: string) => ids.has(id) })
}

type OrdinaryUse = 'drop' | 'gift' | 'trade' | 'storage' | 'dismantle' | 'fabrication-input' | 'fabrication-output' | 'loot' | 'duplicate'

/** For generic destination adapters. Existing ordinary adapters use their disjoint counted/gear catalogs. */
export function assertOrdinaryItemUse(catalog: PrimaryItemCatalog, definitionId: string, use: OrdinaryUse) {
  if (catalog.has(definitionId)) throw Error('Primary item cannot be used for ' + use)
}

export interface CharacterPossessions {
  readonly inventory: ResourceInventory
  readonly primary: readonly PrimaryItemInstance[]
}

/** One owner edge per identity, with protected instances outside the ordinary capacity and equipment graphs. */
export function partitionCharacterPossessions(runId: string, possessions: CharacterPossessions,
  resources: ResourceCatalog, counted: CountItemCatalog, catalog: PrimaryItemCatalog) {
  if (!runId || !Array.isArray(possessions.primary)) throw Error('Invalid character possessions')
  const inventory = possessions.inventory
  if (Object.keys(inventory.quantities).length) throw Error('Lifecycle custody requires whole-item counts')
  const equipment = inventory.equipment && validateEquipment(inventory.equipment)
  const ids = new Set(equipment?.instances.map(item => item.id))
  for (const primary of possessions.primary) {
    if (!primary || Object.keys(primary).sort().join(',') !== 'definitionId,id,runId' ||
        typeof primary.id !== 'string' || !/^[A-Za-z0-9:_-]{1,128}$/.test(primary.id) ||
        typeof primary.definitionId !== 'string' || !catalog.has(primary.definitionId) ||
        primary.runId !== runId || ids.has(primary.id)) throw Error('Invalid or duplicate primary item')
    ids.add(primary.id)
  }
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
  return { emptied, recoverable, slots: ordinaryUsage.slots, protected: structuredClone(possessions.primary) }
}

export function resolvePossessions(runId: string, possessions: CharacterPossessions,
  event: 'safe-logout' | 'unsafe-logout' | 'transfer' | 'death',
  resources: ResourceCatalog, counted: CountItemCatalog, catalog: PrimaryItemCatalog) {
  const partition = partitionCharacterPossessions(runId, possessions, resources, counted, catalog)
  switch (event) {
    case 'safe-logout':
      return { retained: { inventory: structuredClone(possessions.inventory), primary: partition.protected }, loot: null }
    case 'unsafe-logout':
    case 'transfer':
      return { retained: { inventory: partition.emptied, primary: partition.protected }, loot: partition.recoverable }
    case 'death':
      return { retained: { inventory: partition.emptied, primary: [] }, loot: partition.recoverable }
  }
  throw Error('Invalid lifecycle possession event')
}
