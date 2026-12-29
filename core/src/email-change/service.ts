import { changesAccess } from '../accounts/access-changes'
import { accessibleAccount, utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { authAbuse } from '../auth/abuse'
import { actionTokens, hashToken } from '../auth/tokens'
import { normalizeMailRecipient, type createOutbox } from '../mail/outbox'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
export type EmailChangeOptions = { outbox: ReturnType<typeof createOutbox> }
type Context = { accountId: string; sessionId: string }
const hour = 3_600_000
const recentAuth = 10 * 60_000

export function accountEmailChanges(
  repository: Repository, abuseKey: Buffer, apiOrigin: string, { outbox }: EmailChangeOptions, clock: Clock = utcClock,
) {
  const { accounts, sessions, tokens } = repository.models
  const actions = actionTokens(repository.models, clock)
  const abuse = authAbuse(repository.models, abuseKey, clock)
  const liveSession = (context: Context, now: Date) => ({
    _id: context.sessionId, accountId: context.accountId, revokedAt: null, expiresAt: { $gt: now },
  })
  const activeAccount = (context: Context) => ({ _id: context.accountId, ...accessibleAccount(clock.now()) })

  return {
    async request(context: Context & { authenticatedAt: Date }, proposedAddress: string, ip: string) {
      const now = clock.now()
      if (!(await abuse.take('emailChange', 'ip', ip, [20, hour])).allowed ||
          +context.authenticatedAt <= +now - recentAuth || context.authenticatedAt > now) return
      let addressKey: string
      try { addressKey = normalizeMailRecipient(proposedAddress) } catch { return }
      if (!(await abuse.take('emailChange', 'account', context.accountId)).allowed ||
          !(await abuse.take('emailChangeTarget', 'identifier', addressKey)).allowed) return

      await repository.transaction(async session => {
        const checkedAt = clock.now()
        const account = await accounts.findOne(activeAccount(context)).session(session).lean()
        if (!account || account.emailKey === addressKey) return
        const locked = await sessions.updateOne({
          ...liveSession(context, checkedAt), createdAt: { $gt: new Date(+checkedAt - recentAuth), $lte: checkedAt },
        }, { $inc: { credentialRevision: 1 } }, { session })
        if (!locked.matchedCount) return
        // Use the same account write fence as login and other credential changes.
        await accounts.updateOne(activeAccount(context), { $inc: { sessionRevision: 1 } }, { session })
        const issued = await actions.issue({ accountId: context.accountId, sessionId: context.sessionId, purpose: 'email-change', addressKey }, session)
        const url = new URL('/api/v1/auth/confirm-email-change', apiOrigin)
        url.hash = new URLSearchParams({ token: issued.token }).toString()
        await outbox.enqueue({
          accountId: context.accountId, to: addressKey, kind: 'email-change', url: url.href,
          tokenHash: issued.tokenHash, expiresAt: issued.expiresAt,
        }, session)
      })
    },

    async confirm(context: Context, token: string, ip: string) {
      if (!(await abuse.take('emailChangeConfirm', 'ip', ip)).allowed ||
          !(await abuse.take('emailChangeConfirm', 'account', context.accountId)).allowed ||
          !/^[A-Za-z0-9_-]{43}$/.test(token)) return false
      try {
        return await repository.transaction(async session => {
          const now = clock.now()
          const pending = await tokens.findOne({
            accountId: context.accountId, sessionId: context.sessionId, purpose: 'email-change', tokenHash: hashToken(token), consumedAt: null, expiresAt: { $gt: now },
          }).session(session).lean()
          if (!pending?.addressKey) return false
          const account = await accounts.findOne(activeAccount(context)).session(session).lean()
          if (!account || account.emailKey === pending.addressKey) return false
          // Fence concurrent logout of the initiating session. The unique account
          // email index arbitrates cross-account races and aborts losers.
          const locked = await sessions.updateOne(liveSession(context, now),
            { $inc: { credentialRevision: 1 } }, { session })
          if (!locked.matchedCount) return false
          if (!await actions.consume(token, { ...context, purpose: 'email-change', addressKey: pending.addressKey }, session)) {
            return false
          }
          changesAccess(context.accountId, session)
          await accounts.updateOne(activeAccount(context), {
            $set: { emailKey: pending.addressKey, emailVerifiedAt: now },
            $unset: { nextVerificationReminderAt: 1, verificationMailRequestedAt: 1 },
            $inc: { sessionRevision: 1 },
          }, { session })
          await tokens.deleteMany({ accountId: context.accountId, purpose: { $in: ['reset', 'verification'] } }, { session })
          await sessions.updateMany({ accountId: context.accountId, _id: { $ne: context.sessionId }, revokedAt: null },
            { $set: { revokedAt: now } }, { session })
          await outbox.enqueue({ accountId: context.accountId, to: account.emailKey, kind: 'email-changed',
            expiresAt: new Date(+now + 24 * hour) }, session)
          return true
        })
      } catch (error) {
        if ((error as { code?: number })?.code === 11000) return false
        throw error
      }
    },
  }
}
