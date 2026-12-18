import type { ClientSession, Db } from 'mongodb'
import { accountEligibility } from './lifecycle'

/** Inside the authoritative write, serialize with B1 account changes and session revocation. */
export async function lockGameplaySession(db: Db, session: ClientSession, accountId: string, sessionId: string, now: Date) {
  if (!session.inTransaction()) throw Error('Gameplay session requires a transaction')
  const account = await db.collection<Parameters<typeof accountEligibility>[0] & { _id: string }>('accounts')
    .findOneAndUpdate({ _id: accountId, status: 'active' }, { $inc: { sessionRevision: 1 } }, { session })
  if (!account || !accountEligibility(account, now).gameplayAccess) return false
  const active = await db.collection<{ _id: string; accountId: string; expiresAt: Date }>('sessions').updateOne(
    { _id: sessionId, accountId, revokedAt: null, expiresAt: { $gt: now } },
    { $inc: { gameplayRevision: 1 } }, { session })
  return active.modifiedCount === 1
}
