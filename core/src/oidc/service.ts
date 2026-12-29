import { createHash, createHmac } from 'node:crypto'
import type { ClientSession } from 'mongoose'
import { changesAccess } from '../accounts/access-changes'
import { accessibleAccount, normalizeUsername, utcClock, type Clock } from '../accounts/lifecycle'
import { endIfExpired } from '../accounts/provisional'
import type { openAccountRepository } from '../accounts/repository'
import { authAbuse } from '../auth/abuse'
import { hashToken, randomToken } from '../auth/tokens'
import { normalizeMailRecipient, type createOutbox } from '../mail/outbox'
import { accountSecurityNotices } from '../mail/security-notices'
import { emailReclaim } from '../registration/reclaim'
import { day, verificationMail } from '../registration/verification-mail'
import type { accountSessions } from '../sessions/service'
import { verifyIdentity, type OidcProvider } from './provider'

type Sessions = Awaited<ReturnType<typeof accountSessions>>
type Repository = Awaited<ReturnType<typeof openAccountRepository>>
type Context = { accountId: string; sessionId: string }
type Mode = 'login' | 'link'
import type { RecoverySink } from '../account-lifecycle/service'

/** The client screens that a sign-in can return to, by the mark that its state carries. */
const returnMarks = { game: 'g', 'account-preview': 'p' } as const
export type ReturnEntry = keyof typeof returnMarks
export const isReturnEntry = (value: unknown): value is ReturnEntry =>
  typeof value === 'string' && Object.hasOwn(returnMarks, value)

export interface OidcOptions {
  repository: Repository
  provider: OidcProvider
  callbackUrl: string
  flowKey: Buffer
  outbox: ReturnType<typeof createOutbox>
  termsVersion: string
  privacyVersion: string
  clock?: Clock
}
const minute = 60_000
const opaque = /^[A-Za-z0-9_-]{43}$/
const statePattern = /^[A-Za-z0-9_-]{43}(?:\.([gp]))?$/
/** Where a state asks to return, or undefined for a client that reads JSON. An unknown state proves nothing else. */
export function returnEntry(state: string): ReturnEntry | undefined {
  const mark = statePattern.exec(state)?.[1]
  return (Object.keys(returnMarks) as ReturnEntry[]).find(entry => returnMarks[entry] === mark)
}
const verified = { status: 'active' as const, emailVerifiedAt: { $type: 'date' as const } }
const duplicate = (error: unknown) => (error as { code?: number })?.code === 11000

export function localOidc(
  options: OidcOptions, sessions: Sessions, apiOrigin: string, abuseKey: Buffer,
  captcha: (value: string, action: string, ip: string) => Promise<boolean>, offerRecovery?: RecoverySink,
) {
  const { repository, provider, callbackUrl, flowKey, outbox, termsVersion, privacyVersion, clock = utcClock } = options
  const callback = new URL('/api/v1/auth/google/callback', apiOrigin).href
  const endpoint = new URL(provider.authorizationEndpoint)
  if (callbackUrl !== callback || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !provider.clientId || !provider.issuer ||
      flowKey.length !== 32 || flowKey.equals(abuseKey) || !termsVersion || !privacyVersion) {
    throw new Error('Invalid local OIDC configuration')
  }
  const { oidcFlows, accounts, identities, sessions: sessionRows } = repository.models
  const limiter = authAbuse(repository.models, abuseKey, clock)
  const security = accountSecurityNotices(repository.models, clock, outbox)
  const mail = verificationMail(repository, outbox, apiOrigin, clock)
  const reclaim = emailReclaim(repository, outbox, apiOrigin, abuseKey, clock)
  const key = (purpose: string, state: string) => createHmac('sha256', flowKey)
    .update(JSON.stringify([purpose, provider.issuer, provider.clientId, callback, state])).digest('base64url')
  // Persist a non-secret fingerprint so stale or differently configured
  // processes cannot consume one another's state or completion tickets.
  const providerBinding = hashToken(JSON.stringify([provider.issuer, provider.clientId, callback]))
  const slot = (kind: string, browserHash: string) => hashToken(JSON.stringify([providerBinding, kind, browserHash]))
  /** A verified account with a recent sign-in. Only such an account can get another way to sign in. */
  async function mayLink(context: Context, now: Date) {
    return !!await accounts.exists({ _id: context.accountId, ...verified }) && !!await sessionRows.exists({
      _id: context.sessionId, accountId: context.accountId, revokedAt: null, expiresAt: { $gt: now },
      createdAt: { $gt: new Date(+now - 10 * minute), $lte: now },
    })
  }
  async function lock(context: Context, session: ClientSession, only: object = {}) {
    const now = clock.now()
    // Serialize identity changes with login, logout-all and suspension.
    const result = await accounts.updateOne({ _id: context.accountId, ...accessibleAccount(now), ...only }, {
      $inc: { sessionRevision: 1 },
    }, { session })
    if (!result.matchedCount) return false
    // Take the session write lock too, so a concurrent single-session logout
    // cannot commit before a link/unlink using that session.
    const current = await sessionRows.updateOne({
      _id: context.sessionId, accountId: context.accountId, revokedAt: null, expiresAt: { $gt: now },
      createdAt: { $gt: new Date(+now - 10 * minute), $lte: now },
    }, { $inc: { identityRevision: 1 } }, { session })
    return current.matchedCount === 1
  }
  async function saveFlow(browser: string, kind: string, expiresAt: Date, data: object = {}, mark = '') {
    const secret = randomToken() + mark
    const browserHash = hashToken(browser)
    await oidcFlows.replaceOne({ _id: slot(kind, browserHash) }, {
      ...data, providerBinding, secretHash: hashToken(secret), browserHash, kind, expiresAt,
    }, { upsert: true })
    return secret
  }

  return {
    async begin(mode: Mode, value: string, challenge: string, ip: string, context?: Context,
      returnTo?: { origin: string; entry: ReturnEntry }) {
      if (!(await limiter.take('oidc', 'ip', ip)).allowed) return null
      const challenged = !(await limiter.take('oidcChallenge', 'ip', ip)).allowed
      if (challenged && !await captcha(challenge, 'oidc', ip)) return null
      if (mode === 'link' && (!context || !await mayLink(context, clock.now()))) return null
      const browser = opaque.test(value) ? value : randomToken()
      const state = await saveFlow(browser, mode, new Date(+clock.now() + 10 * minute),
        { ...context, ...(mode === 'login' && challenged && { challengedLogin: true }), returnOrigin: returnTo?.origin },
        returnTo && '.' + returnMarks[returnTo.entry])
      const url = new URL(endpoint)
      url.search = new URLSearchParams({
        client_id: provider.clientId, redirect_uri: callback, scope: 'openid email profile', response_type: 'code',
        state, nonce: key('nonce', state), code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(key('pkce', state)).digest('base64url'),
      }).toString()
      return { url: url.href, browser }
    },

    /** The client origin that a browser's own sign-in started from. An expired one still says it. */
    async returnOrigin(state: string, browser: string) {
      if (!returnEntry(state) || !opaque.test(browser)) return undefined
      const flow = await oidcFlows.findOne({
        providerBinding, secretHash: hashToken(state), browserHash: hashToken(browser), kind: 'login',
      }).select('returnOrigin').lean()
      return flow?.returnOrigin ?? undefined
    },

    /** End a sign-in that the provider refused or the player canceled, so that its state cannot be used later. */
    async abandon(state: string, browser: string) {
      if (!statePattern.test(state) || !opaque.test(browser)) return
      await oidcFlows.deleteOne({
        providerBinding, secretHash: hashToken(state), browserHash: hashToken(browser), kind: 'login',
      })
    },

    /** Whether this browser can still complete a registration. Reading it uses nothing up. */
    async pendingRegistration(ticket: string, browser: string) {
      if (!opaque.test(ticket) || !opaque.test(browser)) return false
      return !!await oidcFlows.exists({
        providerBinding, secretHash: hashToken(ticket), browserHash: hashToken(browser), kind: 'complete-registration',
        expiresAt: { $gt: clock.now() },
      })
    },

    async callback(state: string, code: string, browser: string, ip: string) {
      if (!statePattern.test(state) || !opaque.test(browser) || !code || code.length > 2048 ||
          !(await limiter.take('oidc', 'ip', ip)).allowed) return null
      const flow = await oidcFlows.findOneAndDelete({
        providerBinding, secretHash: hashToken(state), browserHash: hashToken(browser), kind: { $in: ['login', 'link'] },
        expiresAt: { $gt: clock.now() },
      }).lean()
      if (!flow) return null
      const token = await provider.exchange({ code, verifier: key('pkce', state), redirectUri: callback })
      const claims = await verifyIdentity(provider, token, key('nonce', state), clock.now())
      const identity = { issuer: provider.issuer, subject: claims.subject }
      if (flow.kind === 'link') {
        const ticket = await saveFlow(browser, 'complete-link', flow.expiresAt, {
          accountId: flow.accountId, sessionId: flow.sessionId, subject: identity.subject,
        })
        return { kind: 'link' as const, ticket }
      }
      const existing = await identities.findOne(identity).lean()
      // The identity of an expired account is free again, also before a sweep has removed that account.
      if (existing && !await endIfExpired(repository, existing.accountId, clock.now())) {
        const credentials = await sessions.issueFederated(existing.accountId, existing._id, flow.challengedLogin === true)
        if (!credentials) await offerRecovery?.({ accountId: existing.accountId, ip })
        return credentials ? { kind: 'signed-in' as const, credentials } : null
      }
      if (!claims.email) return null
      const email = normalizeMailRecipient(claims.email)
      const ticket = await saveFlow(browser, 'complete-registration', new Date(+clock.now() + 15 * minute), {
        subject: identity.subject, email, emailVerified: claims.verified && provider.trustsEmail(email, claims.hostedDomain),
      })
      return { kind: 'registration' as const, ticket }
    },

    async register(ticket: string, browser: string, input: { username: string; termsVersion: string; privacyVersion: string }, ip: string) {
      if (!opaque.test(ticket) || !opaque.test(browser) || input.termsVersion !== termsVersion ||
          input.privacyVersion !== privacyVersion || !(await limiter.take('registration', 'ip', ip)).allowed) return null
      normalizeUsername(input.username)
      let address: string | undefined
      try {
        return await repository.transaction(async session => {
          const flow = await oidcFlows.findOneAndDelete({
            providerBinding, secretHash: hashToken(ticket), browserHash: hashToken(browser), kind: 'complete-registration',
            expiresAt: { $gt: clock.now() },
          }, { session }).lean()
          if (!flow?.email || !flow.subject) return null
          address = flow.email
          const account = await repository.insertAccount({ username: input.username, email: flow.email, termsVersion, privacyVersion }, session)
          if (!account) throw new Error('Account insert failed')
          const [identity] = await identities.create([{
            accountId: account._id, issuer: provider.issuer, subject: flow.subject, createdAt: clock.now(),
          }], { session })
          if (!identity) throw new Error('Identity insert failed')
          if (flow.emailVerified) {
            await accounts.updateOne({ _id: account._id }, { $set: { emailVerifiedAt: clock.now() } }, { session })
          } else {
            await accounts.updateOne({ _id: account._id }, {
              $set: { nextVerificationReminderAt: new Date(+account.createdAt + 3 * day) },
            }, { session })
            await mail.queue(account._id, flow.email, session)
          }
          // The session belongs to the same transaction. If it cannot be opened, no account exists and the ticket still works.
          return sessions.openRegistered(account._id, identity._id, session)
        })
      } catch (error) {
        if (!duplicate(error)) throw error
        if (address) await reclaim.offer(address)
        return null
      } finally {
        if (address) await offerRecovery?.({ identifier: address, ip })
      }
    },

    async link(ticket: string, browser: string, context: Context) {
      if (!opaque.test(ticket) || !opaque.test(browser)) return false
      try {
        return await repository.transaction(async session => {
          if (!await lock(context, session, verified)) return false
          const flow = await oidcFlows.findOneAndDelete({
            providerBinding, secretHash: hashToken(ticket), browserHash: hashToken(browser), kind: 'complete-link',
            accountId: context.accountId, sessionId: context.sessionId, expiresAt: { $gt: clock.now() },
          }, { session }).lean()
          if (!flow?.subject ||
              await identities.exists({ accountId: context.accountId, issuer: provider.issuer }).session(session)) return false
          await identities.create([{
            accountId: context.accountId, issuer: provider.issuer, subject: flow.subject, createdAt: clock.now(),
          }], { session })
          await security.record('provider-linked', context.accountId, session)
          return true
        })
      } catch (error) {
        if (duplicate(error)) return false
        throw error
      }
    },

    async unlink(context: Context) {
      return repository.transaction(async session => {
        if (!await lock(context, session)) return false
        const account = await accounts.findById(context.accountId).select('+passwordHash').session(session).lean()
        const identity = await identities.findOne({ accountId: context.accountId, issuer: provider.issuer }).session(session).lean()
        if (!account || !identity) return false
        // This composition enables password login and its configured issuer.
        // Other stored issuer rows cannot sign in through this composition.
        const hasPassword = account.passwordHash?.startsWith('$argon2id$')
        const hasAnotherEnabledIdentity = hasPassword || await identities.exists({
          accountId: context.accountId, _id: { $ne: identity._id }, issuer: provider.issuer,
        }).session(session)
        if (!hasAnotherEnabledIdentity) return false
        await identities.deleteOne({ _id: identity._id, accountId: context.accountId }, { session })
        changesAccess(context.accountId, session)
        await sessionRows.updateMany({ accountId: context.accountId, identityId: identity._id, revokedAt: null }, {
          $set: { revokedAt: clock.now() },
        }, { session })
        await security.record('provider-unlinked', context.accountId, session)
        return true
      })
    },
  }
}
