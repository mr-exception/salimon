import type { Db } from 'mongodb'
import {
  InventoryLedger, ItemCatalog, type ItemDefinition, type Location, type Transfer,
} from '../../../client/src/itemInventory/ledger.ts'

interface AuthorityRecord {
  _id: 'inventory'
  revision: string
  catalog: ItemDefinition[]
}
type LocationRecord = Location & { _id: string }

function collections(db: Db) {
  if (!/^salimon_inventory_fixture_[a-f0-9]{32}$/.test(db.databaseName)) {
    throw new Error('Inventory fixture requires a disposable database')
  }
  return {
    authority: db.collection<AuthorityRecord>('authority'),
    locations: db.collection<LocationRecord>('locations'),
  }
}

export async function seedInventory(db: Db, catalog: ItemDefinition[], locations: Location[]) {
  const store = collections(db)
  const initial = new InventoryLedger(new ItemCatalog(catalog), locations).snapshot()
  // Fixture initialization happens once, before any connection may transfer.
  await store.authority.insertOne({ _id: 'inventory', revision: '0', catalog })
  await store.locations.insertMany(initial.locations.map(location => ({ ...location, _id: location.id })))
}

/** Two persisted location rows and one aggregate revision. The principal is
 * trusted synthetic test input, supplied separately from the command. */
export async function transferInventory(db: Db, principal: string, request: Transfer): Promise<bigint> {
  const store = collections(db)
  const command = structuredClone(request)
  return db.client.withSession(session => session.withTransaction(async () => {
    const authority = await store.authority.findOne({ _id: 'inventory' }, { session })
    if (!authority || authority.revision !== command.revision.toString()) {
      throw new Error('Stale inventory revision')
    }
    const rows = await store.locations.find({}, { session }).toArray()
    const locations = rows.map(({ _id, ...location }) => {
      if (_id !== location.id) throw new Error('Invalid persisted location identity')
      return location
    })
    const ledger = new InventoryLedger(new ItemCatalog(authority.catalog), locations)
    ledger.transfer(principal, { ...command, revision: 0n })

    const next = command.revision + 1n
    const fence = await store.authority.updateOne(
      { _id: 'inventory', revision: authority.revision },
      { $set: { revision: next.toString() } },
      { session },
    )
    if (fence.modifiedCount !== 1) throw new Error('Stale inventory revision')

    const updated = ledger.snapshot().locations
    for (const id of [command.source, command.destination]) {
      const location = updated.find(entry => entry.id === id)!
      const write = await store.locations.replaceOne({ _id: id }, { ...location, _id: id }, { session })
      if (write.matchedCount !== 1) throw new Error('Inventory location disappeared')
    }
    return next
  }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', journal: true } }))
}
