import { randomUUID } from 'node:crypto'
import { hash } from '@node-rs/argon2'
import { accountEligibility, normalizeUsername, utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { authAbuse } from '../auth/abuse'
import { hashNewPassword, verifyPassword, passwordHashOptions, type PasswordRange } from '../auth/password'
import { actionTokens, hashToken } from '../auth/tokens'
import { normalizeMailRecipient, type createOutbox } from '../mail/outbox'
import { day, verificationMail } from './verification-mail'

export class InvalidRegistration extends Error {}

type Repository = Awaited<ReturnType<typeof openAccountRepository>>
export interface RegistrationOptions {
  repository: Repository
  outbox: ReturnType<typeof createOutbox>
  apiOrigin: string
  abuseKey: Buffer
  screenPassword: PasswordRange
  validateCaptcha: (token: string, action: string, ip: string) => Promise<boolean>
  termsVersion: string
  privacyVersion: string
  clock?: Clock
}

const duplicate = (error: unknown) => (error as { code?: number })?.code === 11000

function validated<T>(check: () => T) {
  try { return check() } catch { throw new InvalidRegistration() }
}

export async function manualRegistration(options: RegistrationOptions) {
  const { repository, outbox, apiOrigin, abuseKey, screenPassword, validateCaptcha, termsVersion, privacyVersion, clock = utcClock } = options
  if (!termsVersion || !privacyVersion) throw new Error('Missing policy versions')
  const { accounts, tokens: tokenRows } = repository.models
  const tokens = actionTokens(repository.models, clock)
  const mail = verificationMail(repository, outbox, apiOrigin, clock)
  const rate = authAbuse(repository.models, abuseKey, clock)
  const dummyHash = await hash(randomUUID(), passwordHashOptions)
  const activeUnverified = { status: 'active', emailVerifiedAt: null } as const

  return {
    async register(input: { username: string; email: string; password: string; captcha: string; termsVersion: string; privacyVersion: string }, ip: string) {
      validated(() => normalizeUsername(input.username))
      const email = validated(() => normalizeMailRecipient(input.email))
      if (input.termsVersion !== termsVersion || input.privacyVersion !== privacyVersion) throw new InvalidRegistration()
      if (!(await rate.take('registration', 'ip', ip)).allowed) return
      if (!await validateCaptcha(input.captcha, 'register', ip)) throw new InvalidRegistration()
      const passwordHash = await hashNewPassword(input.password, screenPassword)
      try {
        await repository.transaction(async session => {
          const account = await repository.insertAccount({ username: input.username, email, termsVersion, privacyVersion }, session)
          if (!account) throw new Error('Account insert failed')
          await accounts.updateOne({ _id: account.id }, {
            $set: { passwordHash, nextVerificationReminderAt: new Date(+account.createdAt + 3 * day) },
          }, { session })
          await mail.queue(account.id, email, session)
        })
      } catch (error) {
        if (!duplicate(error)) throw error
      }
      return true
    },

    async verify(token: string, ip: string) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token) || !(await rate.take('verification', 'ip', ip)).allowed) return null
      return repository.transaction(async session => {
        const row = await tokenRows.findOne({ tokenHash: hashToken(token), purpose: 'verification' }).session(session).lean()
        if (!row?.accountId || !row.addressKey) return null
        const account = await accounts.findOne({ _id: row.accountId, emailKey: row.addressKey, ...activeUnverified }).session(session).lean()
        if (!account || !await tokens.consume(token, { purpose: 'verification', accountId: row.accountId, addressKey: row.addressKey }, session)) {
          return null
        }
        const emailVerifiedAt = clock.now()
        await accounts.updateOne({ _id: row.accountId }, {
          $set: { emailVerifiedAt }, $unset: { nextVerificationReminderAt: 1 },
        }, { session })
        return accountEligibility({ ...account, status: 'active', emailVerifiedAt }, emailVerifiedAt)
      })
    },

    async resend(address: string, ip: string) {
      const email = validated(() => normalizeMailRecipient(address))
      if (!(await rate.take('resend', 'ip', ip, [30, 60 * 60_000])).allowed ||
          !(await rate.take('resendCooldown', 'identifier', email)).allowed ||
          !(await rate.take('resend', 'identifier', email)).allowed) return
      const account = await accounts.findOne({ emailKey: email, ...activeUnverified }).select('_id').lean()
      if (!account || !(await rate.take('resendCooldown', 'account', account._id)).allowed ||
          !(await rate.take('resend', 'account', account._id)).allowed) return
      await repository.transaction(async session => {
        // Take the account write lock shared by verification, correction and reminders.
        const result = await accounts.updateOne({ _id: account._id, emailKey: email, ...activeUnverified }, {
          $set: { verificationMailRequestedAt: clock.now() },
        }, { session })
        if (result.matchedCount) await mail.queue(account._id, email, session)
      })
    },

    async correct(address: string, newAddress: string, password: string, ip: string) {
      const email = validated(() => normalizeMailRecipient(address))
      const nextEmail = validated(() => normalizeMailRecipient(newAddress))
      if (!(await rate.take('emailChange', 'ip', ip, [20, 60 * 60_000])).allowed ||
          !(await rate.take('emailChange', 'identifier', email)).allowed) return
      const account = await accounts.findOne({ emailKey: email, ...activeUnverified }).select('+passwordHash').lean()
      const valid = await verifyPassword(account?.passwordHash ?? dummyHash, password)
      if (!valid || !account?.passwordHash || email === nextEmail) return
      // Anonymous requests spend only the IP and identifier budgets above.
      if (!(await rate.take('emailChange', 'account', account._id)).allowed) return
      try {
        await repository.transaction(async session => {
          const result = await accounts.updateOne({
            _id: account._id, emailKey: email, passwordHash: account.passwordHash, ...activeUnverified,
          }, { $set: { emailKey: nextEmail } }, { session })
          if (result.matchedCount) {
            await tokenRows.deleteMany({ accountId: account._id, purpose: 'email-change' }, { session })
            await mail.queue(account._id, nextEmail, session)
          }
        })
      } catch (error) {
        if (!duplicate(error)) throw error
      }
    },
  }
}
