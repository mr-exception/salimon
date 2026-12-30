import type { ClientSession } from 'mongoose'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { hash } from '@node-rs/argon2'
import { changesAccess } from '../accounts/access-changes'
import { accessibleAccount, accountEligibility, normalizeEmail, normalizeUsername, utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { authAbuse } from '../auth/abuse'
import { accessTokens } from '../auth/access-token'
import { passwordHashOptions, verifyPassword } from '../auth/password'
import { hashToken, randomToken } from '../auth/tokens'

import { accountSecurityNotices } from '../mail/security-notices'
import type { createOutbox } from '../mail/outbox'

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
export interface SessionOptions {
  repository: Repository
  keyring: Parameters<typeof accessTokens>[0]
  abuseKey: Buffer
  csrfKey: Buffer
  validateCaptcha: (token: string, action: string, ip: string) => Promise<boolean>
  securityOutbox?: ReturnType<typeof createOutbox>
  clock?: Clock
}

export const accessLifetime = 6 * 60 * 60 * 1000
export const refreshLifetime = 7 * 24 * 60 * 60 * 1000
const duplicateGrace = 5000
export const sessionIdFormat = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const refreshFormat = /^[A-Za-z0-9_-]{43}$/

export async function accountSessions(options: SessionOptions) {
  const { repository, keyring, abuseKey, csrfKey, validateCaptcha, clock = utcClock } = options
  if (csrfKey.length !== 32 || csrfKey.equals(abuseKey)) throw new Error('Invalid session keys')
  const { accounts, sessions, refreshReceipts } = repository.models
  const jwt = accessTokens(keyring, clock)
  const changes = accountAccess(repository.models, clock)
  const abuse = authAbuse(repository.models, abuseKey, clock)
  const security = accountSecurityNotices(repository.models, clock, options.securityOutbox)
  const dummy = await hash(randomUUID(), passwordHashOptions)
  const csrfFor = (id: string) => createHmac('sha256', csrfKey).update(id).digest('base64url')
  function validCsrf(id: string, csrf: string) {
    return refreshFormat.test(csrf) && timingSafeEqual(Buffer.from(csrfFor(id)), Buffer.from(csrf))
  }
  const liveSession = (now: Date) => ({ revokedAt: null, expiresAt: { $gt: now } })
  const activeAccount = (id: string) => ({ _id: id, ...accessibleAccount(clock.now()) })
  const credentials = (accountId: string, sessionId: string, refresh: string) => ({
    access: jwt.sign(accountId, sessionId), refresh, csrf: csrfFor(sessionId),
  })

  async function context(access: string) {
    const claims = jwt.verify(access)
    if (!claims) return null
    const { accountId, sessionId } = claims
    const now = clock.now()
    const session = await sessions.findOne({ _id: sessionId, accountId, ...liveSession(now) })
      .select('createdAt').lean()
    if (!session) return null
    const account = await accounts.findOne(activeAccount(accountId)).lean()
    if (!account) return null
    const { verificationDeadline, emailVerifiedAt, username } = account
    return {
      accountId, sessionId, authenticatedAt: session.createdAt, csrf: csrfFor(sessionId), username, verificationDeadline, emailVerified: !!emailVerifiedAt,
      ...accountEligibility({ verificationDeadline, emailVerifiedAt, status: 'active' }, now),
    }
  }

  async function createSession(accountId: string, session: ClientSession, identityId?: string) {
    const secret = randomToken()
    const sessionId = randomUUID()
    const now = clock.now()
    await sessions.create([{
      _id: sessionId, accountId, familyId: sessionId, refreshHash: hashToken(secret),
      createdAt: now, expiresAt: new Date(+now + refreshLifetime), identityId,
    }], { session })
    return credentials(accountId, sessionId, secret)
  }

  return {
    context,
    /** What a signed access token says. It proves nothing about the session or the account now. */
    claims: jwt.verify,
    /** The first session of an account that the same transaction creates. Nothing else can hold that account yet. */
    openRegistered(accountId: string, identityId: string, session: ClientSession) {
      return createSession(accountId, session, identityId)
    },
    async issueFederated(accountId: string, identityId: string, challengedLogin = false) {
      return repository.transaction(async session => {
        const locked = await accounts.updateOne(activeAccount(accountId), { $inc: { sessionRevision: 1 } }, { session })
        if (!locked.matchedCount ||
            !await repository.models.identities.exists({ _id: identityId, accountId }).session(session)) return null
        const issued = await createSession(accountId, session, identityId)
        if (challengedLogin) await security.record('suspicious-login', accountId, session)
        return issued
      })
    },
    validCsrf,

    async login(identifier: string, password: string, captcha: string, ip: string) {
      let filter: { emailKey: string } | { usernameKey: string }
      try {
        filter = identifier.includes('@') ? { emailKey: normalizeEmail(identifier) } : { usernameKey: normalizeUsername(identifier) }
      } catch { return null }
      const normalized = 'emailKey' in filter ? filter.emailKey : filter.usernameKey
      if (!(await abuse.take('login', 'ip', ip, [60, 60_000])).allowed ||
          !(await abuse.take('login', 'identifier', normalized, [20, 15 * 60_000])).allowed) return null
      const account = await accounts.findOne(filter).select('+passwordHash').lean()
      const eligible = account && accountEligibility(account, clock.now()).accountAccess && !!account.passwordHash
      const gate = eligible ? await abuse.take('login', 'account', account._id) : null
      const allowed = gate?.allowed && (!gate.challenge || await validateCaptcha(captcha, 'login', ip))
      const valid = await verifyPassword(allowed ? account?.passwordHash ?? dummy : dummy, password)
      if (!allowed || !valid || !account?.passwordHash) {
        await abuse.audit('login_failed', eligible ? account._id : undefined)
        return null
      }
      const issued = await repository.transaction(async session => {
        const locked = await accounts.updateOne({
          ...activeAccount(account._id), ...filter, passwordHash: account.passwordHash,
        }, { $inc: { sessionRevision: 1 } }, { session })
        if (!locked.matchedCount) return null
        const issued = await createSession(account._id, session)
        if (gate.challenge) await security.record('suspicious-login', account._id, session)
        return issued
      })
      if (issued) await abuse.clearLoginFailures(account._id)
      return issued
    },

    async csrf(secret: string, ip: string) {
      if (!refreshFormat.test(secret) || !(await abuse.take('refresh', 'ip', ip, [120, 60_000])).allowed) return null
      const current = await sessions.findOne({ refreshHash: hashToken(secret), ...liveSession(clock.now()) })
        .select('_id accountId').lean()
      return current && await accounts.exists(activeAccount(current.accountId)) ? csrfFor(current._id) : null
    },

    async refresh(secret: string, requestId: string, csrf: string, ip: string) {
      if (!refreshFormat.test(secret) || !sessionIdFormat.test(requestId) ||
          !(await abuse.take('refresh', 'ip', ip, [120, 60_000])).allowed) return { kind: 'denied' } as const
      const oldHash = hashToken(secret)
      const requestHash = hashToken(requestId)
      const current = await sessions.findOne({ refreshHash: oldHash, ...liveSession(clock.now()) }).lean()
      if (current && (!validCsrf(current._id, csrf) ||
        !(await abuse.take('refresh', 'session', current._id)).allowed)) return { kind: 'denied' } as const

      const outcome = await repository.transaction(async session => {
        const now = clock.now()
        const existing = await sessions.findOne({ refreshHash: oldHash, ...liveSession(now) }).session(session).lean()
        if (current && existing && validCsrf(existing._id, csrf) &&
            await accounts.exists(activeAccount(existing.accountId)).session(session)) {
          const next = randomToken()
          await sessions.updateOne({ _id: existing._id, refreshHash: oldHash }, {
            $set: { refreshHash: hashToken(next), expiresAt: new Date(+now + refreshLifetime), lastRefreshedAt: now },
          }, { session })
          await refreshReceipts.create([{
            _id: oldHash, accountId: existing.accountId, sessionId: existing._id, familyId: existing.familyId,
            requestHash, consumedAt: now, expiresAt: existing.expiresAt,
          }], { session })
          return { kind: 'rotated', ...credentials(existing.accountId, existing._id, next) } as const
        }
        const receipt = await refreshReceipts.findOne({ _id: oldHash, expiresAt: { $gt: now } }).session(session).lean()
        if (!receipt || !validCsrf(receipt.sessionId, csrf) ||
            !await sessions.exists({ _id: receipt.sessionId, accountId: receipt.accountId, ...liveSession(now) }).session(session)) return { kind: 'denied' } as const
        if (receipt.requestHash === requestHash && +now - +receipt.consumedAt < duplicateGrace) {
          return { kind: 'conflict' } as const
        }
        changesAccess(receipt.accountId, session)
        const revoked = await sessions.updateMany({
          accountId: receipt.accountId, familyId: receipt.familyId, revokedAt: null,
        }, { $set: { revokedAt: now } }, { session })
        return { kind: 'denied', replay: revoked.modifiedCount > 0, accountId: receipt.accountId } as const
      })
      if (outcome.kind === 'denied' && 'replay' in outcome && outcome.replay) await abuse.audit('token_rejected', outcome.accountId)
      return outcome
    },

    async list(accountId: string, sessionId: string) {
      const rows = await sessions.find({ accountId, ...liveSession(clock.now()) })
        .select('_id createdAt lastRefreshedAt expiresAt').sort({ createdAt: -1, _id: 1 }).lean()
      return rows.map(row => ({
        id: row._id, current: row._id === sessionId, createdAt: row.createdAt,
        lastRefreshedAt: row.lastRefreshedAt, expiresAt: row.expiresAt,
      }))
    },

    async revoke(accountId: string, sessionId: string) {
      await repository.transaction(session => changes.revoke(accountId, sessionId, session))
    },

    async revokeAll(accountId: string) {
      await repository.transaction(session => changes.revokeAll(accountId, session))
    },
  }
}

/** What an operator can do to the access of an account, each in a transaction of the caller. All of them say first that the access changes, and tell
 * whether there was anything to change. */
export function accountAccess({ accounts, sessions }: Pick<Repository['models'], 'accounts' | 'sessions'>, clock: Clock = utcClock) {
  const end = async (filter: { accountId: string; _id?: string }, session: ClientSession) =>
    (await sessions.updateMany({ ...filter, revokedAt: null }, { $set: { revokedAt: clock.now() } }, { session })).modifiedCount > 0
  return {
    async suspend(accountId: string, session: ClientSession) {
      changesAccess(accountId, session)
      const changed = await accounts.updateOne({ _id: accountId, status: 'active' }, { $set: { status: 'suspended' } }, { session })
      if (!changed.matchedCount) return false
      await end({ accountId }, session)
      return true
    },
    /** Takes a suspension back. The sessions stay revoked. An account that was never verified and is past its deadline stays suspended,
     * because an active one would end at once and lose its name. */
    async reactivate(accountId: string, session: ClientSession) {
      changesAccess(accountId, session)
      const changed = await accounts.updateOne({ ...accessibleAccount(clock.now()), _id: accountId, status: 'suspended' },
        { $set: { status: 'active' }, $inc: { sessionRevision: 1 } }, { session })
      return changed.matchedCount > 0
    },
    async revoke(accountId: string, sessionId: string, session: ClientSession) {
      changesAccess(accountId, session)
      return end({ accountId, _id: sessionId }, session)
    },
    async revokeAll(accountId: string, session: ClientSession) {
      changesAccess(accountId, session)
      const locked = await accounts.updateOne({ _id: accountId, ...accessibleAccount(clock.now()) }, { $inc: { sessionRevision: 1 } }, { session })
      return locked.matchedCount > 0 && end({ accountId }, session)
    },
  }
}

export function suspendAccount(repository: Repository, accountId: string, clock: Clock = utcClock) {
  return repository.transaction(session => accountAccess(repository.models, clock).suspend(accountId, session))
}
