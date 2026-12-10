import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'
import { utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { hashToken } from './tokens'

type Models = Awaited<ReturnType<typeof openAccountRepository>>['models']
const minute = 60_000
const hour = 60 * minute

export const authLimits = {
  registration: [5, hour], login: [5, 15 * minute], resendCooldown: [1, minute],
  resend: [5, hour], reset: [3, hour], recovery: [3, hour],
  emailChange: [3, 24 * hour], refresh: [30, minute],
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
      value: string, policy: readonly [number, number] = authLimits[action]) {
      const [limit, window] = policy
      if (!Object.hasOwn(authLimits, action) || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000 ||
        !Number.isSafeInteger(window) || window < 1000 || window > 24 * hour) throw new Error('Invalid rate-limit policy')
      const now = clock.now()
      const digest = key(action, scope, value)
      const reset = { $lte: [{ $ifNull: ['$expiresAt', now] }, now] }
      const update = (upsert: boolean) => models.limits.findOneAndUpdate({ _id: digest }, [{
        $set: {
          key: digest,
          count: { $cond: [reset, 1, { $min: [limit + 9, { $add: ['$count', 1] }] }] },
          expiresAt: { $cond: [reset, new Date(+now + window), '$expiresAt'] },
        },
      }], { upsert, new: true, setDefaultsOnInsert: false }).lean().orFail()
      const result = await update(true).catch(error => {
        if ((error as { code?: number })?.code !== 11000) throw error
        return update(false)
      })
      const delayMs = action === 'login' && result.count >= limit ?
        Math.min(60_000, 1000 * 2 ** Math.max(0, result.count - limit)) : 0
      return { allowed: result.count <= limit, expiresAt: result.expiresAt, delayMs }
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
