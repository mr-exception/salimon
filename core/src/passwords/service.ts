import type { ClientSession } from 'mongoose'
import { changesAccess } from '../accounts/access-changes'
import { accessibleAccount, utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { authAbuse } from '../auth/abuse'
import { hashNewPassword, verifyPassword, type PasswordRange } from '../auth/password'
import { actionTokens, hashToken } from '../auth/tokens'
import { log } from '../log'
import { normalizeMailRecipient, type createOutbox } from '../mail/outbox'

import { recoveryIngress } from '../accounts/recovery-ingress'
import { resetRequestQueue } from './reset-queue'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
export type PasswordOptions = { outbox: ReturnType<typeof createOutbox>; screenPassword: PasswordRange; ingressKey?: Buffer }
type Context = { accountId: string; sessionId: string }
const hour = 3_600_000
const recentAuth = 10 * 60_000
const tokenFormat = /^[A-Za-z0-9_-]{43}$/
const verifiedAccount = { status: 'active' as const, emailVerifiedAt: { $type: 'date' as const } }

export function logResetRequestFailure(error: unknown) {
  log('warn', 'core.password_reset_request_failed', {}, error)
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

  async function issueReset(emailKey: string, createdAt: Date, session: ClientSession) {
    const eligible = {
      emailKey, ...verifiedAccount, emailVerifiedAt: { $type: 'date' as const, $lte: createdAt },
      passwordHash: { $exists: true }, createdAt: { $lte: createdAt },
    }
    const account = await accounts.findOne(eligible).select('_id').session(session).lean()
    if (!account) return
    // Serialize issuing with other links of the account and with credential and address mutations.
    const locked = await accounts.updateOne({ _id: account._id, ...eligible },
      { $inc: { sessionRevision: 1 } }, { session })
    if (!locked.matchedCount) return
    const binding = { purpose: 'reset' as const, accountId: account._id, addressKey: emailKey }
    // At most three links are valid. A fourth is not sent, because it would have to end one that someone may be using.
    const place = await actions.resetPlace(binding, session)
    if (!place || !(await abuse.take('reset', 'account', account._id, undefined, session)).allowed) return
    const issued = await actions.issue(binding, session, place)
    const url = new URL('/api/v1/auth/reset-password', apiOrigin)
    url.hash = new URLSearchParams({ token: issued.token }).toString()
    await outbox.enqueue({ accountId: account._id, to: emailKey, kind: 'reset', url: url.href,
      tokenHash: issued.tokenHash, expiresAt: issued.expiresAt }, session)
  }

  const ingress = options.ingressKey && recoveryIngress<string>(repository, options.ingressKey, abuseKey, 'reset', clock)
  const local = ingress ? undefined : resetRequestQueue<string>(
    email => repository.transaction(session => issueReset(email, clock.now(), session)), logResetRequestFailure)

  return {
    async update(context: Context, password: string, oldPassword: string | undefined, ip: string) {
      if (!(await abuse.take('passwordUpdate', 'ip', ip, [60, hour])).allowed ||
          !(await abuse.take('passwordUpdate', 'account', context.accountId)).allowed) return false
      const first = oldPassword === undefined
      const account = await accounts.findOne({ _id: context.accountId, ...accessibleAccount(clock.now()) }).select('+passwordHash').lean()
      if (!account) return false
      const passwordFilter = first ? { $exists: false } : account.passwordHash
      if (first ? account.passwordHash !== undefined
        : !account.passwordHash || !await verifyPassword(account.passwordHash, oldPassword)) return false
      const passwordHash = await hashNewPassword(password, screenPassword)
      return repository.transaction(async session => {
        const now = clock.now()
        const eligible = { _id: account._id, ...accessibleAccount(now), emailKey: account.emailKey, passwordHash: passwordFilter }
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
        changesAccess(account._id, session)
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
      return emailKey
    },
    /** Only a request that enters the queue counts for its address, so repeated ones cannot use up the owner's attempts. */
    async enqueueReset(address: string, ip: string) {
      const allowed = async (session?: ClientSession) => (await abuse.take('reset', 'identifier', address, undefined, session)).allowed
      return ingress ? ingress.submit(address, ip, allowed) : await allowed() && local!.submit(address)
    },
    async processNextReset() { return ingress?.processNext(issueReset) ?? false },
    async waitForResetRequests() { await local?.idle() },
    async beforeApplicationShutdown() { await local?.close() },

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
        changesAccess(account._id, session)
        await accounts.updateOne(eligible, { $set: { passwordHash }, $inc: { sessionRevision: 1 } }, { session })
        // One link was enough. The others end with it.
        await tokens.deleteMany({ accountId: account._id, purpose: 'reset', consumedAt: null }, { session })
        await sessions.updateMany({ accountId: account._id, revokedAt: null },
          { $set: { revokedAt: clock.now() } }, { session })
        await notify(account, session)
        return true
      })
    },
  }
}
