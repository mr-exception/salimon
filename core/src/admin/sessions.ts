import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { hash } from '@node-rs/argon2'
import type { ClientSession } from 'mongoose'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { authAbuse } from '../auth/abuse'
import { hashNewPassword, passwordHashOptions, verifyPassword, type PasswordRange } from '../auth/password'
import { hashToken, randomToken } from '../auth/tokens'
import { protectedPayload } from '../mail/protected-payload'
import { adminAudit, type AuditOutcome } from './audit'
import type { AdminConfig } from './config'
import { staffName } from './members'
import { permissionsOf, type Permission } from './permissions'
import type { AdminRepository } from './repository'
import { base32, matchTotp, newRecoveryCode, newTotpSecret, plainRecoveryCode, totpUri } from './totp'

const minute = 60_000
/** The approved lengths of a staff session: its end without a request, its end in any case, and the time for the second step. */
export const staffSessionLimits = { idleMs: 30 * minute, totalMs: 8 * 60 * minute, secondStepMs: 5 * minute }
const recoveryCodeCount = 10
const tokenFormat = /^[A-Za-z0-9_-]{43}$/

export interface StaffSession {
  readonly staffId: string
  readonly sessionId: string
  readonly name: string
  readonly role: string
  readonly permissions: readonly Permission[]
  readonly recoveryCodesLeft: number
  readonly endsAt: Date
  /** When the second factor was last proven. */
  readonly verifiedAt: Date
}

export interface Caller { readonly ip: string; readonly requestId?: string }
type Refused = { readonly kind: 'denied' } | { readonly kind: 'limited'; readonly retryAfterMs: number }
const denied: Refused = { kind: 'denied' }

export interface StaffSessionOptions {
  readonly repository: AdminRepository
  readonly config: AdminConfig
  readonly screenPassword: PasswordRange
  readonly clock?: Clock
}

export async function staffSessions({ repository, config, screenPassword, clock = utcClock }: StaffSessionOptions) {
  const { staff, sessions, limits } = repository.models
  // Staff limits are counted apart from those of players. The audit of players is not used.
  const abuse = authAbuse({ limits, events: undefined as never }, config.abuseKey, clock)
  const audit = adminAudit(repository, clock)
  const secrets = protectedPayload(config.mfaKey)
  const dummy = await hash(randomUUID(), passwordHashOptions)
  const csrfFor = (sessionId: string) => createHmac('sha256', config.csrfKey).update('staff\0' + sessionId).digest('base64url')
  const validCsrf = (sessionId: string, csrf: string) => tokenFormat.test(csrf) && timingSafeEqual(Buffer.from(csrfFor(sessionId)), Buffer.from(csrf))
  const recoveryHash = (staffId: string, code: string) => createHmac('sha256', config.mfaKey).update(`recovery\0${staffId}\0${plainRecoveryCode(code)}`).digest('hex')

  const after = (ms: number) => new Date(+clock.now() + ms)
  const report = (caller: Caller, action: string, outcome: AuditOutcome, staffId?: string, session?: ClientSession) =>
    audit.record({ action, outcome, staffId, requestId: caller.requestId }, session)

  /** Counts every attempt, also those that turn out right. Only a completed sign-in clears the count of the member. */
  async function allowed(ip: string, name?: string): Promise<Refused | null> {
    const client = await abuse.take('login', 'ip', ip, [20, 15 * minute])
    if (!client.allowed) return { kind: 'limited', retryAfterMs: +client.expiresAt - +clock.now() }
    if (name === undefined) return null
    const member = await abuse.take('login', 'account', name)
    return member.allowed ? null : { kind: 'limited', retryAfterMs: member.delayMs }
  }

  /** A new token at each step, so that one from before the second factor is never worth more later. */
  async function open(staffId: string, session: ClientSession) {
    const token = randomToken(), _id = randomUUID(), now = clock.now()
    await sessions.create([{ _id, tokenHash: hashToken(token), staffId, stage: 'active', createdAt: now, verifiedAt: now,
      expiresAt: after(staffSessionLimits.idleMs), endsAt: after(staffSessionLimits.totalMs) }], { session })
    return { token, csrf: csrfFor(_id) }
  }

  async function waiting(token: string, csrf: string, stage: 'password' | 'enrollment') {
    if (!tokenFormat.test(token)) return null
    const session = await sessions.findOne({ tokenHash: hashToken(token), stage, expiresAt: { $gt: clock.now() } })
      .select('+enrollmentHash +passwordHash +mfaSecret').lean()
    if (!session || !validCsrf(session._id, csrf)) return null
    const member = await staff.findOne({ _id: session.staffId, status: 'active' }).select('+mfaSecret').lean()
    return member && { session, member }
  }

  return {
    csrfFor, validCsrf,

    /** The live session of a token. It lasts longer with each request, except for one that the page makes by itself. */
    async authenticate(token: string, background = false): Promise<StaffSession | null> {
      if (!tokenFormat.test(token)) return null
      const live = { tokenHash: hashToken(token), stage: 'active' as const, expiresAt: { $gt: clock.now() }, endsAt: { $gt: clock.now() } }
      const session = await (background ? sessions.findOne(live)
        : sessions.findOneAndUpdate(live, [{ $set: { expiresAt: { $min: ['$endsAt', after(staffSessionLimits.idleMs)] } } }], { updatePipeline: true })).lean()
      if (!session?.verifiedAt) return null
      const member = await staff.findOne({ _id: session.staffId, status: 'active' }).select('name role +recoveryHashes').lean()
      return member && { staffId: member._id, sessionId: session._id, name: member.name, role: member.role, permissions: permissionsOf(member.role, config.commands),
        recoveryCodesLeft: member.recoveryHashes?.length ?? 0, endsAt: session.endsAt, verifiedAt: session.verifiedAt }
    },

    async login(input: { name: string; password: string }, caller: Caller, previous = '') {
      let name: string
      try { name = staffName(input.name) } catch { name = '' }
      const refused = await allowed(caller.ip, name || undefined)
      if (refused) return refused
      const member = name ? await staff.findOne({ name, status: 'active' }).select('+passwordHash').lean() : null
      // Always one comparison, so that the time tells nothing about the name.
      const valid = await verifyPassword(member?.passwordHash ?? dummy, input.password)
      if (!member?.passwordHash || !valid) {
        await report(caller, 'auth.password', 'denied', member?._id)
        return denied
      }
      return repository.transaction(async session => {
        const locked = await staff.updateOne({ _id: member._id, status: 'active', passwordHash: member.passwordHash }, { $inc: { revision: 1 } }, { session })
        if (!locked.matchedCount) return denied
        if (tokenFormat.test(previous)) await sessions.deleteOne({ tokenHash: hashToken(previous) }, { session })
        const token = randomToken(), _id = randomUUID(), end = after(staffSessionLimits.secondStepMs)
        await sessions.create([{ _id, tokenHash: hashToken(token), staffId: member._id, stage: 'password', createdAt: clock.now(), expiresAt: end, endsAt: end }], { session })
        await report(caller, 'auth.password', 'succeeded', member._id, session)
        return { kind: 'second-step', token, csrf: csrfFor(_id) } as const
      })
    },

    /** The second step takes a code of the authenticator app or a recovery code. Each works once. */
    async verify(token: string, csrf: string, input: { code: string } | { recoveryCode: string }, caller: Caller) {
      const found = await waiting(token, csrf, 'password')
      if (!found) return denied
      const { session: pending, member } = found
      const refused = await allowed(caller.ip, member.name)
      if (refused) return refused
      const recovery = 'recoveryCode' in input
      const action = recovery ? 'auth.recovery-code' : 'auth.mfa'
      const issued = await repository.transaction(async session => {
        if (!member.mfaSecret) return null
        let changed
        if (recovery) {
          const digest = recoveryHash(member._id, input.recoveryCode)
          changed = await staff.updateOne({ _id: member._id, status: 'active', mfaSecret: member.mfaSecret, recoveryHashes: digest },
            { $pull: { recoveryHashes: digest }, $inc: { revision: 1 } }, { session })
        } else {
          const step = matchTotp(Buffer.from(secrets.open<string>(member._id, member.mfaSecret), 'base64'), input.code, clock.now())
          if (step === undefined) return null
          changed = await staff.updateOne({ _id: member._id, status: 'active', mfaSecret: member.mfaSecret, mfaStep: { $lt: step } },
            { $set: { mfaStep: step }, $inc: { revision: 1 } }, { session })
        }
        // The first step can only be completed once, also by two requests at the same time.
        if (!changed.modifiedCount || !(await sessions.deleteOne({ _id: pending._id }, { session })).deletedCount) return null
        await report(caller, action, 'succeeded', member._id, session)
        return open(member._id, session)
      })
      if (!issued) {
        await report(caller, action, 'denied', member._id)
        return denied
      }
      await abuse.clearLoginFailures(member.name)
      return { kind: 'signed-in', ...issued } as const
    },

    /** Starts an enrollment. The member stays as it is until the first valid code, so an abandoned attempt can be repeated. */
    async enroll(input: { code: string; password: string }, caller: Caller) {
      const refused = await allowed(caller.ip)
      if (refused) return refused
      const enrollmentHash = hashToken(input.code)
      const member = tokenFormat.test(input.code)
        ? await staff.findOne({ enrollmentHash, enrollmentExpiresAt: { $gt: clock.now() }, status: 'active' }).select('+enrollmentExpiresAt').lean() : null
      if (!member?.enrollmentExpiresAt) {
        await report(caller, 'auth.enroll', 'denied')
        return denied
      }
      const passwordHash = await hashNewPassword(input.password, screenPassword)
      const token = randomToken(), _id = randomUUID(), secret = newTotpSecret(), end = member.enrollmentExpiresAt
      await sessions.create({ _id, tokenHash: hashToken(token), staffId: member._id, stage: 'enrollment', createdAt: clock.now(), expiresAt: end, endsAt: end,
        enrollmentHash, passwordHash, mfaSecret: secrets.seal(member._id, secret.toString('base64')) })
      return { kind: 'second-step', token, csrf: csrfFor(_id), name: member.name, secret: base32(secret), uri: totpUri(secret, member.name) } as const
    },

    async confirmEnrollment(token: string, csrf: string, code: string, caller: Caller) {
      const found = await waiting(token, csrf, 'enrollment')
      if (!found) return denied
      const { session: pending, member } = found
      const refused = await allowed(caller.ip, member.name)
      if (refused) return refused
      const step = matchTotp(Buffer.from(secrets.open<string>(member._id, pending.mfaSecret ?? ''), 'base64'), code, clock.now())
      const recoveryCodes = Array.from({ length: recoveryCodeCount }, newRecoveryCode)
      const issued = step === undefined ? null : await repository.transaction(async session => {
        const changed = await staff.updateOne({ _id: member._id, status: 'active', enrollmentHash: pending.enrollmentHash, enrollmentExpiresAt: { $gt: clock.now() } }, {
          $set: { passwordHash: pending.passwordHash, mfaSecret: pending.mfaSecret, mfaStep: step, recoveryHashes: recoveryCodes.map(one => recoveryHash(member._id, one)) },
          $unset: { enrollmentHash: 1, enrollmentExpiresAt: 1 }, $inc: { revision: 1 },
        }, { session })
        if (!changed.modifiedCount) return null
        await sessions.deleteMany({ staffId: member._id }, { session })
        await report(caller, 'auth.enroll', 'succeeded', member._id, session)
        return open(member._id, session)
      })
      if (!issued) {
        await report(caller, 'auth.enroll', 'denied', member._id)
        return denied
      }
      await abuse.clearLoginFailures(member.name)
      return { kind: 'signed-in', ...issued, recoveryCodes } as const
    },

    /** A new code of the app in a running session. The proof of a command must be fresh. */
    async prove({ staffId, sessionId, name }: StaffSession, code: string, caller: Caller) {
      const refused = await allowed(caller.ip, name)
      if (refused) return refused
      const member = await staff.findOne({ _id: staffId, status: 'active' }).select('+mfaSecret').lean()
      const step = member?.mfaSecret ? matchTotp(Buffer.from(secrets.open<string>(staffId, member.mfaSecret), 'base64'), code, clock.now()) : undefined
      const proven = step !== undefined && await repository.transaction(async session => {
        const changed = await staff.updateOne({ _id: staffId, status: 'active', mfaSecret: member!.mfaSecret, mfaStep: { $lt: step } }, { $set: { mfaStep: step }, $inc: { revision: 1 } }, { session })
        if (!changed.modifiedCount || !(await sessions.updateOne({ _id: sessionId, stage: 'active' }, { $set: { verifiedAt: clock.now() } }, { session })).matchedCount) return false
        await report(caller, 'auth.prove', 'succeeded', staffId, session)
        return true
      })
      if (!proven) {
        await report(caller, 'auth.prove', 'denied', staffId)
        return denied
      }
      await abuse.clearLoginFailures(name)
      return { kind: 'proven' } as const
    },

    async logout({ sessionId, staffId }: StaffSession, caller: Caller) {
      await repository.transaction(async session => {
        await sessions.deleteOne({ _id: sessionId }, { session })
        await report(caller, 'auth.sign-out', 'succeeded', staffId, session)
      })
    },
  }
}
export type StaffSessions = Awaited<ReturnType<typeof staffSessions>>
