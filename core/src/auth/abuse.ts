import { createHmac } from 'node:crypto'
import type { ClientSession } from 'mongoose'
import { isIP } from 'node:net'
import { utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { hashToken } from './tokens'

/** Staff have limits of their own, by the same rules. */
type Models = Pick<Awaited<ReturnType<typeof openAccountRepository>>['models'], 'limits' | 'events'>
const minute = 60_000
const hour = 60 * minute

export const authLimits = {
  oidc: [40, hour], oidcChallenge: [5, hour], registration: [5, hour], login: [5, 15 * minute], resendCooldown: [1, minute],
  resend: [5, hour], verification: [30, hour], reset: [3, hour], resetConfirm: [30, hour], passwordUpdate: [10, hour], recovery: [3, hour], recoveryConfirm: [20, hour], accountDeletion: [5, hour],
  reclaim: [3, hour], reclaimConfirm: [20, hour],
  emailChange: [3, 24 * hour], emailChangeTarget: [5, 24 * hour], emailChangeConfirm: [30, hour], refresh: [30, minute],
} as const

export const genericAuthFailure = 'Unable to complete the request.'
export const genericAuthAccepted = 'If the request can be completed, further instructions will be sent.'

export function authAbuse(models: Models, keySecret: Buffer, clock: Clock = utcClock) {
  if (keySecret.length !== 32) throw new Error('Invalid abuse key')
  function key(action: string, scope: 'account' | 'identifier' | 'ip' | 'session', value: string) {
    if (!value || value.length > 254 || (scope === 'ip' && !isIP(value))) throw new Error('Invalid rate-limit scope')
    return createHmac('sha256', keySecret).update(JSON.stringify([action, scope, value])).digest('hex')
  }

  return {
    async take(action: keyof typeof authLimits, scope: 'account' | 'identifier' | 'ip' | 'session',
      value: string, policy: readonly [number, number] = authLimits[action], session?: ClientSession) {
      const [limit, window] = policy
      if (!Object.hasOwn(authLimits, action) || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000 ||
        !Number.isSafeInteger(window) || window < 1000 || window > 24 * hour) throw new Error('Invalid rate-limit policy')
      const now = clock.now()
      const digest = key(action, scope, value)
      const progressive = action === 'login' && scope === 'account'
      const newExpiry = new Date(+now + window)
      const reset = { $lte: [{ $ifNull: ['$expiresAt', now] }, now] }
      const blocked = progressive
        ? { $and: [{ $not: [reset] }, { $gt: [{ $ifNull: ['$nextEligibleAt', now] }, now] }] }
        : false
      const count = { $cond: [reset, 1, { $min: [limit + 9, { $add: ['$count', 1] }] }] }
      const expiresAt = { $cond: [reset, newExpiry, '$expiresAt'] }
      const backoff = { $min: [minute, { $multiply: [1000, { $pow: [2, { $subtract: [count, limit] }] }] }] }
      const deadline = { $min: [expiresAt, { $add: [now, backoff] }] }
      const nextEligibleAt = { $cond: [
        blocked, '$nextEligibleAt', { $cond: [{ $gte: [count, limit] }, deadline, '$$REMOVE'] },
      ] }

      // Use the pre-update state to distinguish the winner from requests that
      // observed the timer it just set, including at the exact deadline.
      const update = (upsert: boolean) => models.limits.findOneAndUpdate({ _id: digest }, [{
        $set: {
          key: digest,
          count: { $cond: [blocked, '$count', count] },
          expiresAt,
          ...(progressive ? { nextEligibleAt } : {}),
        },
      }], { upsert, returnDocument: 'before', setDefaultsOnInsert: false, updatePipeline: true, session }).lean()
      const previous = await update(true).catch(error => {
        if (session || (error as { code?: number })?.code !== 11000) throw error
        return update(false).orFail()
      })
      if (!previous || previous.expiresAt <= now) return { allowed: true, expiresAt: newExpiry, delayMs: 0, challenge: false }
      const delayMs = progressive && previous.nextEligibleAt
        ? Math.max(0, +previous.nextEligibleAt - +now)
        : 0
      return {
        allowed: progressive ? delayMs === 0 : previous.count < limit,
        expiresAt: previous.expiresAt,
        delayMs, challenge: progressive && previous.count >= limit,
      }
    },

    async clearLoginFailures(accountId: string) {
      await models.limits.deleteOne({ _id: key('login', 'account', accountId) })
    },

    async claimCaptcha(token: string, expiresAt: Date) {
      const key = 'captcha:' + hashToken(token)
      const now = clock.now()
      if (!(expiresAt > now)) return false
      const updated = await models.limits.updateOne({ key, expiresAt: { $lte: now } }, {
        $set: { count: 1, expiresAt },
      })
      if (updated.modifiedCount === 1) return true
      try {
        await models.limits.create({ _id: key, key, count: 1, expiresAt })
        return true
      } catch (error) {
        if ((error as { code?: number })?.code === 11000) return false
        throw error
      }
    },

    async audit(kind: 'login_failed' | 'rate_limited' | 'captcha_failed' | 'token_rejected', accountId?: string) {
      if (!['login_failed', 'rate_limited', 'captcha_failed', 'token_rejected'].includes(kind) ||
        (accountId !== undefined && !/^[a-f0-9-]{36}$/.test(accountId))) throw new Error('Invalid audit event')
      await models.events.create({ kind, accountId, createdAt: clock.now() })
    },
  }
}
