import { utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>

// The worker schedules this bounded sweep. The transaction arbitrates against reactivation.
export async function purgeDueAccounts(repository: Repository, clock: Clock = utcClock) {
  const { accounts, reservations, identities, oidcFlows, sessions, refreshReceipts, tokens, outbox, events } = repository.models
  const due = await accounts.find({ status: 'deleted', deletionDeadline: { $lte: clock.now() } })
    .sort({ deletionDeadline: 1 }).limit(20).select('_id').lean()
  let purged = 0
  for (const candidate of due) {
    const removed = await repository.transaction(async session => {
      const account = await accounts.findOneAndDelete({
        _id: candidate._id, status: 'deleted', deletionDeadline: { $lte: clock.now() },
      }).session(session).lean()
      if (!account) return false
      await reservations.updateOne({ _id: account.usernameKey }, { $setOnInsert: { _id: account.usernameKey } },
        { session, upsert: true })
      const scope = { accountId: account._id }
      await identities.deleteMany(scope, { session })
      await oidcFlows.deleteMany({ $or: [scope, { email: account.emailKey }] }, { session })
      await sessions.deleteMany(scope, { session })
      await refreshReceipts.deleteMany(scope, { session })
      await tokens.deleteMany(scope, { session })
      await outbox.deleteMany(scope, { session })
      await events.deleteMany(scope, { session })
      return true
    })
    if (removed) purged++
  }
  return purged
}
