import { utcClock, type Clock } from '../accounts/lifecycle'
import { changesAccess } from '../accounts/access-changes'
import { eraseAccountRecords } from '../accounts/provisional'
import type { openAccountRepository } from '../accounts/repository'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>

// The worker schedules this bounded sweep. The transaction arbitrates against reactivation.
export async function purgeDueAccounts(repository: Repository, clock: Clock = utcClock) {
  const { accounts, reservations, oidcFlows } = repository.models
  const due = await accounts.find({ status: 'deleted', deletionDeadline: { $lte: clock.now() } })
    .sort({ deletionDeadline: 1 }).limit(20).select('_id').lean()
  let purged = 0
  for (const candidate of due) {
    const removed = await repository.transaction(async session => {
      changesAccess(candidate._id, session)
      const account = await accounts.findOneAndDelete({
        _id: candidate._id, status: 'deleted', deletionDeadline: { $lte: clock.now() },
      }).session(session).lean()
      if (!account) return false
      // Only a name that belonged to a verified account stays taken.
      if (account.emailVerifiedAt) {
        await reservations.updateOne({ _id: account.usernameKey }, { $setOnInsert: { _id: account.usernameKey } },
          { session, upsert: true })
      } else await reservations.deleteOne({ _id: account.usernameKey }, { session })
      await oidcFlows.deleteMany({ email: account.emailKey }, { session })
      await eraseAccountRecords(repository.models, account._id, session)
      return true
    })
    if (removed) purged++
  }
  return purged
}
