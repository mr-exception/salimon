import { unverifiedAccount, utcClock, type Clock } from '../accounts/lifecycle'
import { endUnverifiedAccount } from '../accounts/provisional'
import type { openAccountRepository } from '../accounts/repository'
import { authAbuse } from '../auth/abuse'
import { actionTokens, hashToken } from '../auth/tokens'
import type { createOutbox } from '../mail/outbox'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>

/** Frees an address that an unverified account holds, for whoever reads its mail. That account ends and nobody else gets anything of it. */
export function emailReclaim(repository: Repository, outbox: ReturnType<typeof createOutbox>, apiOrigin: string, abuseKey: Buffer,
  clock: Clock = utcClock) {
  const { models } = repository
  const tokens = actionTokens(models, clock)
  const rate = authAbuse(models, abuseKey, clock)
  return {
    /** Mail a link to an address that a registration just found taken. A verified account gets none. */
    async offer(emailKey: string) {
      if (!(await rate.take('reclaim', 'identifier', emailKey)).allowed) return
      await repository.transaction(async session => {
        // The same account write lock as verification, correction and deletion take.
        const account = await models.accounts.findOneAndUpdate({ ...unverifiedAccount, emailKey },
          { $inc: { sessionRevision: 1 } }, { session }).select('_id').lean()
        if (!account) return
        const { token, tokenHash, expiresAt } = await tokens.issue({ purpose: 'email-reclaim', accountId: account._id, addressKey: emailKey }, session)
        const url = new URL('/api/v1/auth/reclaim-email', apiOrigin)
        url.hash = new URLSearchParams({ token }).toString()
        await outbox.enqueue({ accountId: account._id, kind: 'email-reclaim', to: emailKey, url: url.href, tokenHash, expiresAt }, session)
      })
    },

    async confirm(token: string, ip: string) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token) || !(await rate.take('reclaimConfirm', 'ip', ip)).allowed) return false
      return repository.transaction(async session => {
        const row = await models.tokens.findOne({ tokenHash: hashToken(token), purpose: 'email-reclaim' }).session(session).lean()
        if (!row?.accountId || !row.addressKey) return false
        const { accountId, addressKey } = row
        // Consumption checks the expiry. The account must still hold this address and still be unverified.
        return await tokens.consume(token, { purpose: 'email-reclaim', accountId, addressKey }, session) &&
          await endUnverifiedAccount(models, { _id: accountId, emailKey: addressKey }, session)
      })
    },
  }
}
