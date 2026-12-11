import type { ClientSession } from 'mongoose'
import type { Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { authLimits } from '../auth/abuse'
import { hashToken } from '../auth/tokens'
import type { createOutbox } from './outbox'
import type { AccountSecurityMailKind } from './templates'

type Models = Awaited<ReturnType<typeof openAccountRepository>>['models']

export function accountSecurityNotices(models: Models, clock: Clock, outbox?: ReturnType<typeof createOutbox>) {
  return {
    async record(kind: AccountSecurityMailKind, accountId: string, session: ClientSession) {
      const now = clock.now()
      await models.events.create([{ kind, accountId, createdAt: now }], { session })
      if (!outbox) return
      const account = await models.accounts.findOne({ _id: accountId, status: 'active',
        emailVerifiedAt: { $type: 'date' } }).select('emailKey').session(session).lean()
      if (!account) return

      if (kind === 'suspicious-login') {
        // The caller already holds the account write fence. Use the existing
        // login window for mail deduplication, independently of failure resets.
        const key = hashToken('suspicious-login-notice:' + accountId)
        const previous = await models.limits.findById(key).session(session).lean()
        if (previous && previous.expiresAt > now) return
        await models.limits.updateOne({ _id: key }, {
          $set: { key, count: 1, expiresAt: new Date(+now + authLimits.login[1]) },
        }, { session, upsert: true })
      }

      await outbox.enqueue({ accountId, to: account.emailKey, kind,
        expiresAt: new Date(+now + 24 * 60 * 60_000) }, session)
    },
  }
}
