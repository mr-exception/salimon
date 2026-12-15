import { InventoryLedger, ItemCatalog, integer, type ItemDefinition, type Location, type Selection } from './ledger.ts'

interface RecordStore {
  read(): string | null
  write(value: string): void
  exclusive<T>(action: () => T): Promise<T>
}
interface Options {
  catalogId: string
  definitions: readonly ItemDefinition[]
  locations: readonly Location[]
  store: RecordStore
}
interface InventoryRecord {
  publication: string
  revision: number
  locations: Location[]
}

/** Fresh inventory persistence. This session owns a single atomic record.
 * Browser callers supply exclusive access and a dedicated storage location. */
export type ItemStorageSession = ReturnType<typeof openItemStorage>

export function openItemStorage({ catalogId, definitions, locations, store }: Options) {
  if (!catalogId) throw Error('Missing catalog revision')
  const catalog = new ItemCatalog(definitions)
  const initial = new InventoryLedger(catalog, locations).snapshot().locations
  const policy = (entries: Location[]) => entries.map(({ id, capacity, withdrawers, depositors }) =>
    ({ id, capacity, withdrawers, depositors }))
  const identities = definitions.map(({ id, unitGrams, stackLimit, unique, yieldJoules }) =>
    [id, unitGrams, stackLimit, unique, yieldJoules]).sort(([a], [b]) => String(a).localeCompare(String(b)))
  const publication = JSON.stringify([catalogId, identities, policy(initial)])
  const initialRecord: InventoryRecord = { publication, revision: 0, locations: initial }

  function load(): InventoryRecord {
    const raw = store.read()
    if (raw === null) return structuredClone(initialRecord)
    const saved = JSON.parse(raw) as InventoryRecord
    if (saved?.publication !== publication) throw Error('Inventory catalog or storage policy changed')
    integer(saved.revision, 0)
    const restored = new InventoryLedger(catalog, saved.locations).snapshot().locations
    if (JSON.stringify(policy(restored)) !== JSON.stringify(policy(initial))) throw Error('Inventory storage policy changed')
    return { ...saved, locations: restored }
  }

  return {
    catalog,
    snapshot: load,
    transfer(principal: string, source: string, destination: string, selection: Selection, revision: number, authorize?: () => void) {
      const command = structuredClone(selection)
      return store.exclusive(() => {
        authorize?.()
        const saved = load()
        if (saved.revision !== revision) throw Error('Stale inventory revision')
        integer(revision + 1, 1)
        const ledger = new InventoryLedger(catalog, saved.locations)
        ledger.transfer(principal, { source, destination, selection: command, revision: 0n })
        // The grant is returned only after the complete replacement succeeds.
        const next = { publication, revision: revision + 1, locations: ledger.snapshot().locations }
        store.write(JSON.stringify(next))
        return next
      })
    },
  }
}
