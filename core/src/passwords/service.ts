import type { ClientSession } from 'mongoose'
import { utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { authAbuse } from '../auth/abuse'
import { hashNewPassword, verifyPassword, type PasswordRange } from '../auth/password'
import { actionTokens, hashToken } from '../auth/tokens'
import { normalizeMailRecipient, type createOutbox } from '../mail/outbox'

import { resetRequestQueue } from './reset-queue'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
export type PasswordOptions = { outbox: ReturnType<typeof createOutbox>; screenPassword: PasswordRange }
type Context = { accountId: string; sessionId: string }
const hour = 3_600_000
const recentAuth = 10 * 60_000
const tokenFormat = /^[A-Za-z0-9_-]{43}$/
const verifiedAccount = { status: 'active' as const, emailVerifiedAt: { $type: 'date' as const } }

export function logResetRequestFailure() {
  process.stderr.write(JSON.stringify({ level: 'warn', event: 'core.password_reset_request_failed' }) + '\n')
}

export function accountPasswords(
  repository: Repository, abuseKey: Buffer, apiOrigin: string, options: PasswordOptions, clock: Clock = utcClock,
) {
  const { accounts, identities, sessions, tokens } = repository.models
  const { outbox, screenPassword } = options
  const actions = actionTokens(repository.models, clock)
  const abuse = authAbuse(repository.models, abuseKey, clock)

  async function notify(account: { _id: string; emailKey: string; emailVerifiedAt?: Date | null }, session: ClientSession) {
    if (!account.emailVerifiedAt) return
    await outbox.enqueue({
      accountId: account._id, to: account.emailKey, kind: 'password-updated', expiresAt: new Date(+clock.now() + 24 * hour),
    }, session)
  }

  const requests = resetRequestQueue(async emailKey => {
    const eligible = { emailKey, ...verifiedAccount, passwordHash: { $exists: true } }
    const account = await accounts.findOne(eligible).select('_id').lean()
    if (!account || !(await abuse.take('reset', 'account', account._id)).allowed) return
    await repository.transaction(async session => {
      // Serialize issue/replacement with credential and address mutations.
      const locked = await accounts.updateOne({ _id: account._id, ...eligible },
        { $inc: { sessionRevision: 1 } }, { session })
      if (!locked.matchedCount) return
      const binding = { purpose: 'reset' as const, accountId: account._id, addressKey: emailKey }
      const issued = await actions.issue(binding, session)
      const url = new URL('/api/v1/auth/reset-password', apiOrigin)
      url.hash = new URLSearchParams({ token: issued.token }).toString()
      await outbox.enqueue({ accountId: account._id, to: emailKey, kind: 'reset', url: url.href,
        tokenHash: issued.tokenHash, expiresAt: issued.expiresAt }, session)
    })
  }, logResetRequestFailure)

  return {
    async update(context: Context, password: string, oldPassword: string | undefined, ip: string) {
      if (!(await abuse.take('passwordUpdate', 'ip', ip, [60, hour])).allowed ||
          !(await abuse.take('passwordUpdate', 'account', context.accountId)).allowed) return false
      const first = oldPassword === undefined
      const account = await accounts.findOne({ _id: context.accountId, status: 'active' }).select('+passwordHash').lean()
      if (!account) return false
      const passwordFilter = first ? { $exists: false } : account.passwordHash
      if (first ? account.passwordHash !== undefined
        : !account.passwordHash || !await verifyPassword(account.passwordHash, oldPassword)) return false
      const passwordHash = await hashNewPassword(password, screenPassword)
      return repository.transaction(async session => {
        const now = clock.now()
        const eligible = { _id: account._id, status: 'active' as const, emailKey: account.emailKey, passwordHash: passwordFilter }
        const currentAccount = await accounts.findOne(eligible).session(session).lean()
        if (!currentAccount) return false
        const live = { _id: context.sessionId, accountId: account._id, revokedAt: null, expiresAt: { $gt: now } }
        if (first) {
          const federated = await sessions.findOne({
            ...live, createdAt: { $gt: new Date(+now - recentAuth), $lte: now },
          }).session(session).lean()
          if (!federated?.identityId ||
              !await identities.exists({ _id: federated.identityId, accountId: account._id }).session(session)) return false
        }
        // Lock the current session as well as the account so concurrent logout
        // cannot authorize a credential mutation from a stale session snapshot.
        const locked = await sessions.updateOne(live, { $inc: { credentialRevision: 1 } }, { session })
        if (!locked.matchedCount) return false
        await accounts.updateOne(eligible, { $set: { passwordHash }, $inc: { sessionRevision: 1 } }, { session })
        await tokens.deleteMany({ accountId: account._id, purpose: 'reset' }, { session })
        if (!first) {
          await sessions.updateMany({ _id: { $ne: context.sessionId }, accountId: account._id, revokedAt: null },
            { $set: { revokedAt: now } }, { session })
        }
        await notify(currentAccount, session)
        return true
      })
    },

    async admitReset(address: string, ip: string) {
      if (!(await abuse.take('reset', 'ip', ip, [30, hour])).allowed) return
      let emailKey: string
      try { emailKey = normalizeMailRecipient(address) } catch { return }
      if ((await abuse.take('reset', 'identifier', emailKey)).allowed) return emailKey
    },
    enqueueReset(address: string) { requests.submit(address) },
    waitForResetRequests: requests.idle,
    beforeApplicationShutdown: requests.close,

    async reset(token: string, password: string, ip: string) {
      if (!(await abuse.take('resetConfirm', 'ip', ip)).allowed || !tokenFormat.test(token)) return false
      const filter = { tokenHash: hashToken(token), purpose: 'reset', consumedAt: null }
      const row = await tokens.findOne({ ...filter, expiresAt: { $gt: clock.now() } }).lean()
      if (!row?.accountId || !row.addressKey) return false
      const passwordHash = await hashNewPassword(password, screenPassword)
      const binding = { purpose: 'reset' as const, accountId: row.accountId, addressKey: row.addressKey }
      return repository.transaction(async session => {
        const eligible = {
          _id: binding.accountId, emailKey: binding.addressKey, ...verifiedAccount, passwordHash: { $exists: true },
        }
        const account = await accounts.findOne(eligible).session(session).lean()
        if (!account || !await actions.consume(token, binding, session)) return false
        await accounts.updateOne(eligible, { $set: { passwordHash }, $inc: { sessionRevision: 1 } }, { session })
        await sessions.updateMany({ accountId: account._id, revokedAt: null },
          { $set: { revokedAt: clock.now() } }, { session })
        await notify(account, session)
        return true
      })
    },
  }
}
