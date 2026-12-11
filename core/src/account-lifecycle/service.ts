import { timingSafeEqual } from 'node:crypto'
import { normalizeEmail, normalizeUsername, utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { authAbuse } from '../auth/abuse'
import { hashNewPassword, type PasswordRange } from '../auth/password'
import { actionTokens, hashToken, randomToken } from '../auth/tokens'
import type { createOutbox } from '../mail/outbox'
import { resetRequestQueue } from '../passwords/reset-queue'
import { purgeDueAccounts } from './purge'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
export type LifecycleOptions = { outbox: ReturnType<typeof createOutbox>; screenPassword: PasswordRange }
type Context = { accountId: string; sessionId: string }
export type RecoveryHint = { identifier: string; ip: string } | { accountId: string; ip: string }
export type RecoverySink = (hint: RecoveryHint) => void
const hour = 3_600_000
const deletionWindow = 28 * 24 * hour
const opaque = /^[A-Za-z0-9_-]{43}$/

export function accountLifecycle(
  repository: Repository, abuseKey: Buffer, apiOrigin: string, options: LifecycleOptions, clock: Clock = utcClock,
) {
  const { accounts, sessions, tokens, refreshReceipts, oidcFlows, identities, outbox: jobs } = repository.models
  const { outbox, screenPassword } = options
  const actions = actionTokens(repository.models, clock)
  const rate = authAbuse(repository.models, abuseKey, clock)
  const recoverable = (now: Date) => ({ status: 'deleted' as const, deletionDeadline: { $gt: now } })
  const logFailure = () => process.stderr.write('{"level":"warn","event":"core.reactivation_request_failed"}\n')
  const recovery = resetRequestQueue<RecoveryHint>(async hint => {
    if (!(await rate.take('recovery', 'ip', hint.ip, [30, hour])).allowed) return
    let filter: { _id: string } | { emailKey: string } | { usernameKey: string }
    if ('accountId' in hint) filter = { _id: hint.accountId }
    else {
      try {
        filter = hint.identifier.includes('@') ? { emailKey: normalizeEmail(hint.identifier) }
          : { usernameKey: normalizeUsername(hint.identifier) }
      } catch { return }
      if (!(await rate.take('recovery', 'identifier', Object.values(filter)[0]!)).allowed) return
    }
    const account = await accounts.findOne({ ...filter, ...recoverable(clock.now()) }).lean()
    if (!account || !(await rate.take('recovery', 'account', account._id)).allowed) return
    await repository.transaction(async session => {
      const locked = await accounts.updateOne({ _id: account._id, emailKey: account.emailKey, ...recoverable(clock.now()) },
        { $inc: { sessionRevision: 1 } }, { session })
      if (!locked.matchedCount) return
      const issued = await actions.issue({ purpose: 'reactivation', accountId: account._id, addressKey: account.emailKey }, session)
      const url = new URL('/api/v1/auth/reactivate-account', apiOrigin)
      url.hash = new URLSearchParams({ token: issued.token }).toString()
      const expiresAt = new Date(Math.min(+issued.expiresAt, +account.deletionDeadline!))
      await outbox.enqueue({ accountId: account._id, to: account.emailKey, kind: 'reactivation',
        url: url.href, tokenHash: issued.tokenHash, expiresAt }, session)
    })
  }, logFailure)

  let timer: ReturnType<typeof setInterval> | undefined
  let purging: Promise<unknown> | undefined

  return {
    offerRecovery(hint: RecoveryHint) { recovery.submit(hint) },
    waitForRecovery: recovery.idle,
    onApplicationBootstrap() {
      timer = setInterval(() => {
        purging ??= purgeDueAccounts(repository, clock)
          .catch(() => process.stderr.write('{"level":"warn","event":"core.account_purge_failed"}\n'))
          .finally(() => { purging = undefined })
      }, 60_000)
      timer.unref()
    },
    async beforeApplicationShutdown() {
      clearInterval(timer)
      await Promise.all([recovery.close(), purging])
    },

    async remove(context: Context, ip: string) {
      if (!(await rate.take('accountDeletion', 'ip', ip, [30, hour])).allowed ||
          !(await rate.take('accountDeletion', 'account', context.accountId)).allowed) return null
      return repository.transaction(async session => {
        const now = clock.now()
        const scope = { accountId: context.accountId }
        const active = { _id: context.accountId, status: 'active' as const }
        const account = await accounts.findOne(active).session(session).lean()
        if (!account) return null
        const locked = await sessions.updateOne({ ...scope, _id: context.sessionId, revokedAt: null,
          expiresAt: { $gt: now }, createdAt: { $gt: new Date(+now - 600_000), $lte: now } },
        { $inc: { credentialRevision: 1 } }, { session })
        if (!locked.matchedCount) return null
        const deletionDeadline = new Date(+now + deletionWindow)
        // For an unverified address, email possession alone cannot reactivate a
        // previously claimed account. Issue separate proof to the recent session.
        const recoveryProof = account.emailVerifiedAt ? undefined : randomToken()
        await accounts.updateOne(active, {
          $set: { status: 'deleted', deletionDeadline, ...(recoveryProof && { deletionProofHash: hashToken(recoveryProof) }) },
          $unset: { nextVerificationReminderAt: 1, verificationMailRequestedAt: 1, ...(!recoveryProof && { deletionProofHash: 1 }) },
          $inc: { sessionRevision: 1 },
        }, { session })
        await sessions.updateMany({ ...scope, revokedAt: null }, { $set: { revokedAt: now } }, { session })
        await refreshReceipts.deleteMany(scope, { session })
        await tokens.deleteMany(scope, { session })
        await oidcFlows.deleteMany(scope, { session })
        await jobs.deleteMany(scope, { session })
        await outbox.enqueue({ ...scope, to: account.emailKey, kind: 'account-deleted',
          expiresAt: new Date(+now + 24 * hour) }, session)
        return { deletionDeadline, ...(recoveryProof && { recoveryProof }) }
      })
    },

    async reactivate(token: string, proof: string, password: string, ip: string) {
      if (!(await rate.take('recoveryConfirm', 'ip', ip)).allowed || !opaque.test(token)) return false
      const tokenQuery = { tokenHash: hashToken(token), purpose: 'reactivation', consumedAt: null }
      const pending = await tokens.findOne({ ...tokenQuery, expiresAt: { $gt: clock.now() } }).lean()
      if (!pending?.accountId || !pending.addressKey) return false
      const binding = { purpose: 'reactivation' as const, accountId: pending.accountId, addressKey: pending.addressKey }
      const filter = { _id: binding.accountId, emailKey: binding.addressKey }
      const snapshot = await accounts.findOne({ ...filter, ...recoverable(clock.now()) }).select('+deletionProofHash').lean()
      if (!snapshot) return false
      let passwordHash: string | undefined
      if (!snapshot.emailVerifiedAt) {
        const storedProof = snapshot.deletionProofHash
        if (!opaque.test(proof) || !storedProof || !/^[a-f0-9]{64}$/.test(storedProof) ||
            !timingSafeEqual(Buffer.from(storedProof, 'hex'), Buffer.from(hashToken(proof), 'hex'))) return false
        passwordHash = await hashNewPassword(password, screenPassword)
      }
      return repository.transaction(async session => {
        const now = clock.now()
        const eligible = { ...filter, ...recoverable(now), emailVerifiedAt: snapshot.emailVerifiedAt ?? null,
          deletionProofHash: snapshot.deletionProofHash ?? null, deletionDeadline: { $gt: now, $eq: snapshot.deletionDeadline } }
        if (!await accounts.exists(eligible).session(session) || !await actions.consume(token, binding, session)) return false
        await accounts.updateOne(eligible, {
          $set: { status: 'active', emailVerifiedAt: snapshot.emailVerifiedAt ?? now, ...(passwordHash && { passwordHash }) },
          $unset: { deletionDeadline: 1, deletionProofHash: 1 }, $inc: { sessionRevision: 1 },
        }, { session })
        if (passwordHash) await identities.deleteMany({ accountId: binding.accountId }, { session })
        await outbox.enqueue({ accountId: binding.accountId, to: binding.addressKey, kind: 'account-reactivated',
          expiresAt: new Date(+now + 24 * hour) }, session)
        return true
      })
    },
  }
}
