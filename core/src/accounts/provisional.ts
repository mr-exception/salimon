import type { ClientSession } from 'mongoose'
import { changesAccess } from './access-changes'
import { unverifiedAccount, utcClock, type Clock } from './lifecycle'
import type { openAccountRepository } from './repository'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
type Models = Repository['models']

/** Accounts that never had a verified address and are past their deadline. A suspended one keeps its name and address for the operator. */
const expired = (now: Date) => ({ ...unverifiedAccount, verificationDeadline: { $lte: now } })

/** Remove everything that signs in to an account that the same transaction just deleted.
 * Game records stay under its random ID, which no other account ever gets. */
export async function eraseAccountRecords({ identities, oidcFlows, sessions, refreshReceipts, tokens, outbox, events }: Models,
  accountId: string, session: ClientSession) {
  const scope = { accountId }
  await identities.deleteMany(scope, { session })
  await oidcFlows.deleteMany(scope, { session })
  await sessions.deleteMany(scope, { session })
  await refreshReceipts.deleteMany(scope, { session })
  await tokens.deleteMany(scope, { session })
  await outbox.deleteMany(scope, { session })
  await events.deleteMany(scope, { session })
}

/** End one unverified account and free its name and address. False if it is verified, suspended or gone by now. */
export async function endUnverifiedAccount(models: Models, filter: { _id: string; emailKey?: string }, session: ClientSession) {
  changesAccess(filter._id, session)
  const account = await models.accounts.findOneAndDelete({ ...filter, ...unverifiedAccount }, { session }).lean()
  if (!account) return false
  await models.reservations.deleteOne({ _id: account.usernameKey }, { session })
  await eraseAccountRecords(models, account._id, session)
  return true
}

/** Free a name and an address that expired accounts still hold because no sweep has run since. */
export async function releaseExpired(models: Models, usernameKey: string, emailKey: string, now: Date, session: ClientSession) {
  const held = await models.accounts.find({ ...expired(now), $or: [{ usernameKey }, { emailKey }] }).select('_id').session(session).lean()
  for (const { _id } of held) await endUnverifiedAccount(models, { _id }, session)
}

/** End this account if it is one that has expired. */
export function endIfExpired(repository: Repository, accountId: string, now: Date) {
  return repository.transaction(async session => !!await repository.models.accounts.exists({ _id: accountId, ...expired(now) }).session(session) &&
    endUnverifiedAccount(repository.models, { _id: accountId }, session))
}

/** One bounded sweep. Every account has its own transaction, so a stopped sweep loses nothing and the next one goes on. */
export async function endExpiredAccounts(repository: Repository, clock: Clock = utcClock) {
  const { models } = repository
  const due = await models.accounts.find(expired(clock.now())).sort({ verificationDeadline: 1 }).limit(20).select('_id').lean()
  let ended = 0
  for (const { _id } of due) {
    if (await repository.transaction(session => endUnverifiedAccount(models, { _id }, session))) ended++
  }
  return ended
}
