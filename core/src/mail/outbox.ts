import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { ClientSession } from 'mongoose'
import type { openAccountRepository } from '../accounts/repository'
import { normalizeEmail, utcClock, type Clock } from '../accounts/lifecycle'
import { PermanentMailFailure, type MailProvider } from './provider'
import { accountLifecycleMail, accountSecurityMail, isAccountSecurityNotice, emailChangedMail, passwordUpdatedMail, renderMail, type ActionMailKind, type NoticeMailKind } from './templates'

type Models = Awaited<ReturnType<typeof openAccountRepository>>['models']
interface Payload { to: string; url?: string; tokenHash?: string }
type MailRequest = { accountId: string; to: string; expiresAt: Date } & (
  { kind: ActionMailKind; url: string; tokenHash: string } | { kind: NoticeMailKind }
)
const leaseTime = 60_000
const sendTimeout = 15_000
const maxAttempts = 5
const unsetPayload = { payload: 1, payloadExpiresAt: 1, leaseId: 1, leaseUntil: 1, recipientKey: 1 } as const

export function normalizeMailRecipient(email: string) {
  const to = normalizeEmail(email)
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(to)) throw new Error('Invalid mail recipient')
  return to
}

export function createOutbox(models: Models, key: Buffer, suppressionKey: Buffer, clock: Clock = utcClock) {
  if (key.length !== 32 || suppressionKey.length !== 32 || key.equals(suppressionKey)) {
    throw new Error('Invalid mail keys')
  }
  const recipientKey = (email: string) => createHmac('sha256', suppressionKey).update('recipient\0').update(normalizeEmail(email)).digest('hex')

  function encrypt(id: string, payload: Payload) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(Buffer.from(id))
    return Buffer.concat([nonce, cipher.update(JSON.stringify(payload)), cipher.final(), cipher.getAuthTag()]).toString('base64')
  }

  function decrypt(id: string, payload: string): Payload {
    const bytes = Buffer.from(payload, 'base64')
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)).setAAD(Buffer.from(id))
    cipher.setAuthTag(bytes.subarray(-16))
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString())
  }

  return {
    async enqueue(input: MailRequest, session?: ClientSession) {
      const now = clock.now()
      if (!(input.expiresAt > now)) throw new Error('Invalid mail expiry or payload')
      const to = normalizeMailRecipient(input.to)
      const payload: Payload = { to }
      if ('url' in input) {
        if (!input.tokenHash || input.url.length > 4096) throw new Error('Invalid mail action')
        renderMail(input.kind, input.url)
        Object.assign(payload, { url: input.url, tokenHash: input.tokenHash })
      }
      const id = randomUUID()
      await models.outbox.create([{
        _id: id, accountId: input.accountId, kind: input.kind, status: 'pending', createdAt: now,
        nextAttemptAt: now, recipientKey: recipientKey(to), payloadExpiresAt: input.expiresAt,
        payload: encrypt(id, payload),
      }], { session })
      return id
    },

    async suppress(email: string, reason: 'bounce' | 'complaint') {
      const digest = recipientKey(email)
      await models.suppression.updateOne({ _id: digest }, {
        $setOnInsert: { createdAt: clock.now(), reason },
      }, { upsert: true })
      await models.outbox.updateMany({ recipientKey: digest, status: 'pending' }, {
        $set: { status: 'failed', outcome: 'suppressed' }, $unset: unsetPayload,
      })
    },

    async deliverNext(provider: MailProvider) {
      const now = clock.now()
      const available = { $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] }
      await models.outbox.updateMany({
        status: 'pending', ...available, $and: [{ $or: [
          { payloadExpiresAt: { $lte: now } }, { attempts: { $gte: maxAttempts } },
        ] }],
      }, { $set: { status: 'failed', outcome: 'expired_or_exhausted' }, $unset: unsetPayload })
      const leaseId = randomUUID()
      const job = await models.outbox.findOneAndUpdate({
        status: 'pending', nextAttemptAt: { $lte: now }, payloadExpiresAt: { $gt: now },
        attempts: { $lt: maxAttempts }, ...available,
      }, {
        $inc: { attempts: 1 }, $set: { leaseId, leaseUntil: new Date(+now + leaseTime) },
      }, { sort: { nextAttemptAt: 1, _id: 1 }, new: true }).lean()
      if (!job) return false

      const owned = { _id: job._id, status: 'pending', leaseId }
      const finish = (status: 'sent' | 'failed', outcome: string, providerMessageId?: string) =>
        models.outbox.updateOne(owned, { $set: { status, outcome, providerMessageId }, $unset: unsetPayload })
      let payload: Payload
      try {
        payload = decrypt(job._id, job.payload ?? '')
      } catch {
        await finish('failed', 'unreadable')
        return true
      }
      const emailNotice = job.kind === 'email-changed'
      const passwordNotice = job.kind === 'password-updated'
      const securityNotice = isAccountSecurityNotice(job.kind) ? job.kind : null
      // The previous address is intentionally no longer current for email-change notices.
      // These jobs only exist if the corresponding address change transaction committed.
      const lifecycleNotice = job.kind === 'account-deleted' || job.kind === 'account-reactivated' ? job.kind : null
      const recoverable = job.kind !== 'reactivation' || await models.accounts.exists({
        _id: job.accountId, emailKey: payload.to, status: 'deleted', deletionDeadline: { $gt: clock.now() },
      })
      const current = lifecycleNotice || emailNotice || (passwordNotice || securityNotice
        ? await models.accounts.exists({
          _id: job.accountId, emailKey: payload.to, status: 'active', emailVerifiedAt: { $type: 'date' },
        })
        : recoverable && payload.tokenHash && payload.url && await models.tokens.exists({
          accountId: job.accountId, purpose: job.kind, addressKey: payload.to, tokenHash: payload.tokenHash,
          consumedAt: null, expiresAt: { $gt: clock.now() },
        }))
      if (!current || !job.payloadExpiresAt || job.payloadExpiresAt <= clock.now()) {
        await finish('failed', 'stale')
        return true
      }
      if (await models.suppression.exists({ _id: job.recipientKey })) {
        await finish('failed', 'suppressed')
        return true
      }
      if (!await models.outbox.exists({ ...owned, leaseUntil: { $gt: new Date(+clock.now() + sendTimeout) } })) return true

      let messageId: string
      try {
        const message = lifecycleNotice ? accountLifecycleMail(lifecycleNotice)
          : emailNotice ? emailChangedMail()
          : securityNotice ? accountSecurityMail(securityNotice)
          : passwordNotice ? passwordUpdatedMail() : renderMail(job.kind as ActionMailKind, payload.url!)
        messageId = await provider.send({
          id: job._id, to: payload.to, ...message,
        }, AbortSignal.timeout(sendTimeout))
      } catch (error) {
        if (error instanceof PermanentMailFailure || job.attempts >= maxAttempts) {
          await finish('failed', error instanceof PermanentMailFailure ? 'rejected' : 'exhausted')
        } else {
          const retryAt = new Date(+clock.now() + Math.min(30_000 * 2 ** (job.attempts - 1), 15 * 60_000))
          if (retryAt >= job.payloadExpiresAt) await finish('failed', 'expired')
          else await models.outbox.updateOne(owned, {
            $set: { nextAttemptAt: retryAt, outcome: 'retry' }, $unset: { leaseId: 1, leaseUntil: 1 },
          })
        }
        return true
      }
      await finish('sent', 'accepted', messageId)
      return true
    },
  }
}
