import { utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { actionTokens } from '../auth/tokens'
import type { createOutbox } from '../mail/outbox'
import type { ClientSession } from 'mongoose'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
type Outbox = ReturnType<typeof createOutbox>
export const day = 24 * 60 * 60 * 1000

export function verificationMail(repository: Repository, outbox: Outbox, apiOrigin: string, clock: Clock = utcClock) {
  const tokens = actionTokens(repository.models, clock)
  const { accounts } = repository.models
  async function queue(accountId: string, email: string, session: ClientSession) {
    const { token, tokenHash, expiresAt } = await tokens.issue({ purpose: 'verification', accountId, addressKey: email }, session)
    // Keep secrets out of server URLs and access logs. The Core confirmation page can
    // extract the fragment and submit the token in the JSON request body.
    const url = new URL('/api/v1/auth/verify-email', apiOrigin)
    url.hash = new URLSearchParams({ token }).toString()
    await outbox.enqueue({ accountId, kind: 'verification', to: email, url: url.href, tokenHash, expiresAt }, session)
  }

  async function queueDueReminder() {
    return repository.transaction(async session => {
      const now = clock.now()
      const account = await accounts.findOne({
        status: 'active', emailVerifiedAt: null, nextVerificationReminderAt: { $lte: now },
      }).sort({ nextVerificationReminderAt: 1, _id: 1 }).session(session).lean()
      if (!account) return false
      const daySix = new Date(+account.createdAt + 6 * day)
      await accounts.updateOne({ _id: account._id }, daySix > now
        ? { $set: { nextVerificationReminderAt: daySix } }
        : { $unset: { nextVerificationReminderAt: 1 } }, { session })
      if (now < account.verificationDeadline) await queue(account._id, account.emailKey, session)
      return true
    })
  }

  return { queue, queueDueReminder }
}
