import type { ClientSession, Db, Document } from 'mongodb'

/** Binding supplied by the region owner and checked against an existing living character. */
export interface CharacterBinding {
  readonly characterId: string
  readonly actorId: string
  readonly regionId: string
  readonly shipId: string
}

interface CarriedInventory<Inventory extends Document> {
  readonly regionId: string
  readonly shipId: string
  readonly revision: number
  readonly inventory: Inventory
  /** What the character learned to do with any gathering tool: the recipes it has paid for, in order. */
  readonly toolUpgrades?: readonly string[]
  /** The character got the one tool that everybody starts with. It stays set when that tool is gone. */
  readonly toolIssued?: true
}

interface Character<Inventory extends Document> {
  readonly _id: string
  readonly actorId: string
  readonly status: 'alive' | 'dead'
  readonly carried: CarriedInventory<Inventory>
}

/** Internal custody only. Character lifecycle owns provisioning and relocating the binding. */
export class CharacterCustody<Inventory extends Document> {
  constructor(private readonly db: Db, private readonly validateInventory: (inventory: Readonly<Inventory>) => void) {}

  private filter(binding: CharacterBinding) {
    if (![binding.characterId, binding.actorId, binding.regionId, binding.shipId].every(id => typeof id === 'string' && id.length)) {
      throw Error('Invalid character custody binding')
    }
    return { _id: binding.characterId, actorId: binding.actorId, status: 'alive' as const,
      'carried.regionId': binding.regionId, 'carried.shipId': binding.shipId }
  }

  async read(binding: CharacterBinding, session: ClientSession) {
    if (!session.inTransaction()) throw Error('Character custody requires a transaction')
    const record = await this.db.collection<Character<Inventory>>('characters')
      .findOne(this.filter(binding), { session, projection: { carried: 1 } })
    if (!record || !Number.isSafeInteger(record.carried.revision) || record.carried.revision < 0) {
      throw Error('Character custody is missing or invalid')
    }
    this.validateInventory(record.carried.inventory)
    return record.carried
  }

  /** Record wear that the live world has already shown. What the player holds stays the same, so its revision does too. */
  async wear(binding: CharacterBinding, change: (inventory: Inventory) => Inventory, session: ClientSession) {
    const { revision, inventory } = await this.read(binding, session)
    const worn = change(inventory)
    if (worn === inventory) return
    this.validateInventory(worn)
    const result = await this.db.collection<Character<Inventory>>('characters').updateOne(
      { ...this.filter(binding), 'carried.revision': revision }, { $set: { 'carried.inventory': worn } } as Document, { session })
    if (result.modifiedCount !== 1) throw Error('Character inventory revision or binding changed')
  }

  async replace(binding: CharacterBinding, revision: number, inventory: Inventory, session: ClientSession,
    learned: Pick<CarriedInventory<Inventory>, 'toolUpgrades' | 'toolIssued'> = {}) {
    if (!session.inTransaction()) throw Error('Character custody requires a transaction')
    if (!Number.isSafeInteger(revision) || revision < 0 || revision === Number.MAX_SAFE_INTEGER) {
      throw Error('Invalid character inventory revision')
    }
    this.validateInventory(inventory)
    const result = await this.db.collection<Character<Inventory>>('characters').updateOne(
      { ...this.filter(binding), 'carried.revision': revision },
      { $set: { 'carried.inventory': inventory, ...(learned.toolUpgrades && { 'carried.toolUpgrades': learned.toolUpgrades }),
        ...(learned.toolIssued && { 'carried.toolIssued': true }) }, $inc: { 'carried.revision': 1 } } as Document, { session },
    )
    if (result.modifiedCount !== 1) throw Error('Character inventory revision or binding changed')
  }
}
