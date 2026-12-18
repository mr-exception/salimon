import type { ClientSession, Db, Document } from 'mongodb'

export interface LiveTick {
  readonly fence: number
  readonly tick: string
}

export interface Ship<State extends Document> {
  readonly _id: string
  readonly regionId: string
  readonly shipId: string
  readonly revision: number
  readonly watermark: number
  readonly containers: readonly { readonly id: string; readonly shipId: string }[]
  readonly craftingGrants: readonly { readonly actorId: string; readonly containerIds: readonly string[] }[]
  readonly state: State
}

export const shipTransaction = { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', journal: true } } as const
export const shipKey = (...ids: string[]) => JSON.stringify(ids)
export const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0

export function verifyShipTick(tick: LiveTick) {
  if (!nonnegative(tick.fence) || tick.fence === 0 || typeof tick.tick !== 'string' ||
      !/^(0|[1-9][0-9]{0,39})$/.test(tick.tick)) throw Error('Unverified ship owner or tick')
}

/** The caller locks the verified region owner in the transaction. */
export async function nextShipOperationSequence(db: Db, ship: Ship<Document>, session: ClientSession) {
  if (!session.inTransaction()) throw Error('Ship custody requires a transaction')
  const counter = await db.collection<{ _id: string; sequence: number }>('ship_operation_sequences')
    .findOneAndUpdate({ _id: ship.regionId, sequence: { $gte: 0, $lt: Number.MAX_SAFE_INTEGER } },
      { $inc: { sequence: 1 } }, { session, returnDocument: 'after' })
  if (!counter || !nonnegative(counter.sequence) || counter.sequence <= ship.watermark) {
    throw Error('Invalid ship commit watermark')
  }
  return counter.sequence
}

/** The caller locks the owner fence and writes its matching receipt in this same transaction. */
export async function commitShipCustody<State extends Document>(db: Db, ship: Ship<State>, state: State, session: ClientSession) {
  const sequence = await nextShipOperationSequence(db, ship, session)
  const revision = ship.revision + 1
  if (!nonnegative(revision)) throw Error('Invalid ship commit watermark')
  const changed = await db.collection<Ship<State>>('ship_custody')
    .updateOne({ _id: ship._id, regionId: ship.regionId, shipId: ship.shipId, revision: ship.revision, watermark: ship.watermark },
      { $set: { state, revision, watermark: sequence } }, { session })
  if (changed.modifiedCount !== 1) throw Error('Ship custody changed')
  return { revision, sequence }
}
