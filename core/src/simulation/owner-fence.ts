import { randomUUID } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import { shipTransaction } from '../ship/ship-custody'

interface OwnerRecord {
  readonly _id: 'universe'
  readonly timeline: string
  readonly owner: string | null
  readonly fence: number
  readonly expiresAt: Date
  readonly operation?: string
}

/** One active Core process owns all active regions initially. MongoDB time
 * decides lease expiry and the same row serializes handoff and durable work.
 * A lost connection can leave a transaction open on that row for a minute, so
 * every wait for it is bounded. The driver ignores its own `timeoutMS` option.
 */
export function simulationOwnerFence(db: Db, timeline: string, leaseMs: number, ioTimeoutMs: number) {
  const owner = randomUUID()
  const records = db.collection<OwnerRecord>('simulation_metadata', {
    writeConcern: shipTransaction.writeConcern,
  })
  const id = { _id: 'universe' as const }
  const live = (fence: number) => ({
    ...id, owner, fence, timeline, $expr: { $gt: ['$expiresAt', '$$NOW'] },
  })
  /** The newest transaction. All of them write the owner's row, so the regions take turns here instead of in conflicts that the driver retries. */
  let newest: Promise<unknown> = Promise.resolve()
  const expiry = [{ $set: { expiresAt: { $add: ['$$NOW', leaseMs] } } }]

  async function lock(fence: number, session: ClientSession) {
    if (!session.inTransaction()) throw Error('Simulation fence requires an active transaction')
    const locked = await records.updateOne(live(fence), { $set: { operation: randomUUID() } }, { session })
    return locked.matchedCount === 1
  }

  return {
    async acquire() {
      const hello = await db.command({ hello: 1, maxTimeMS: ioTimeoutMs })
      if (!hello.setName || !hello.isWritablePrimary) throw Error('Simulation requires a writable replica set')
      await records.updateOne(id, {
        $setOnInsert: { timeline, owner: null, fence: 0, expiresAt: new Date(0) },
      }, { upsert: true, maxTimeMS: ioTimeoutMs }).catch(error => {
        if ((error as { code?: number }).code !== 11000) throw error
      })
      const record = await records.findOneAndUpdate({
        ...id, timeline, fence: { $gte: 0, $lt: Number.MAX_SAFE_INTEGER },
        $expr: { $lte: ['$expiresAt', '$$NOW'] },
      }, [{
        $set: { owner, fence: { $add: ['$fence', 1] }, expiresAt: { $add: ['$$NOW', leaseMs] } },
      }], { returnDocument: 'after', maxTimeMS: ioTimeoutMs })
      if (!record || !Number.isSafeInteger(record.fence)) throw Error('Simulation owner or timeline unavailable')
      return record.fence
    },
    async renew(fence: number) {
      return (await records.updateOne(live(fence), expiry, { maxTimeMS: ioTimeoutMs })).matchedCount === 1
    },
    async release(fence: number) {
      await records.updateOne({ ...id, timeline, owner, fence },
        { $set: { owner: null, expiresAt: new Date(0) } }, { maxTimeMS: ioTimeoutMs })
    },
    lock,
    /** The driver retries conflicts for up to two minutes. Start no attempt after the timeout. */
    async transact<T>(fence: number, action: (session: ClientSession) => Promise<T>) {
      const deadline = performance.now() + ioTimeoutMs, before = newest
      let done = () => {}
      newest = new Promise<void>(resolve => { done = resolve })
      let timer: ReturnType<typeof setTimeout> | undefined
      // A transaction that hangs must not hold up the others for longer than their own time.
      await Promise.race([before, new Promise(resolve => { timer = setTimeout(resolve, ioTimeoutMs) })])
      clearTimeout(timer)
      return db.client.withSession(session => session.withTransaction(async () => {
        if (performance.now() > deadline) throw Error('Simulation transaction timed out')
        if (!await lock(fence, session)) throw Error('Stale simulation owner')
        const result = await action(session)
        if (!await records.findOne(live(fence), { session, projection: { _id: 1 } })) throw Error('Simulation lease expired')
        return result
      }, { ...shipTransaction, maxCommitTimeMS: ioTimeoutMs })).finally(done)
    },
  }
}
