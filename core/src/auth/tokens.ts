import { createHash, randomBytes } from 'node:crypto'
import type { ClientSession } from 'mongoose'
import { utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'

type Models = Awaited<ReturnType<typeof openAccountRepository>>['models']
const minute = 60_000
const lifetimes = {
  verification: 24 * 60 * minute, reset: 30 * minute, 'email-change': 60 * minute,
  reactivation: 60 * minute, 'email-reclaim': 60 * minute, 'google-registration': 15 * minute,
  'provider-link': 10 * minute, 'recent-auth': 10 * minute,
} as const

type Binding =
  | { purpose: 'verification' | 'reactivation' | 'reset' | 'email-reclaim'; accountId: string; addressKey: string }
  | { purpose: 'email-change'; accountId: string; addressKey: string; sessionId: string }
  | { purpose: 'provider-link' | 'recent-auth'; accountId: string; sessionId: string }
  | { purpose: 'google-registration'; addressKey: string; sessionId: string }

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
export const randomToken = () => randomBytes(32).toString('base64url')

function scope(binding: Binding) {
  const accountId = 'accountId' in binding ? binding.accountId : null
  const addressKey = 'addressKey' in binding ? binding.addressKey : null
  const sessionId = 'sessionId' in binding ? binding.sessionId : null
  if (!Object.hasOwn(lifetimes, binding.purpose) ||
    (binding.purpose !== 'google-registration' && !accountId) ||
    (['verification', 'reset', 'email-change', 'reactivation', 'google-registration', 'email-reclaim'].includes(binding.purpose) && !addressKey) ||
    (['email-change', 'provider-link', 'recent-auth', 'google-registration'].includes(binding.purpose) && !sessionId)) {
    throw new Error('Invalid action token binding')
  }
  return { purpose: binding.purpose, accountId, addressKey, sessionId }
}

/** The places where the tokens of a purpose are kept. A new token takes the only one, except for a password reset:
 * its links stay valid beside each other, so that nobody can end a link by asking for another. */
function places({ purpose, accountId, sessionId }: ReturnType<typeof scope>) {
  const first = [purpose, accountId, accountId ? null : sessionId]
  return [first, ...purpose === 'reset' ? [[...first, 1], [...first, 2]] : []].map(place => hashToken(JSON.stringify(place)))
}

export function actionTokens(models: Models, clock: Clock = utcClock) {
  return {
    /** Whether one more reset link can be issued. The transaction must hold the write lock of the account until then. */
    async resetPlace(binding: Binding & { purpose: 'reset' }, session: ClientSession) {
      const all = places(scope(binding))
      const taken = await models.tokens.find({ slot: { $in: all }, consumedAt: null, expiresAt: { $gt: clock.now() } })
        .select('slot').session(session).lean()
      return all.find(slot => !taken.some(token => token.slot === slot))
    },
    async issue(binding: Binding, session?: ClientSession, slot = places(scope(binding))[0]!) {
      const keys = scope(binding)
      const token = randomToken()
      const tokenHash = hashToken(token)
      const createdAt = clock.now()
      const expiresAt = new Date(+createdAt + lifetimes[binding.purpose])
      await models.tokens.updateOne({ slot }, {
        $set: { ...keys, tokenHash, createdAt, expiresAt, consumedAt: null },
      }, { upsert: true, session, runValidators: true })
      return { token, tokenHash, expiresAt }
    },
    async consume(token: string, binding: Binding, session?: ClientSession) {
      if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return false
      const now = clock.now()
      const result = await models.tokens.updateOne({
        ...scope(binding), slot: { $in: places(scope(binding)) }, tokenHash: hashToken(token), consumedAt: null, expiresAt: { $gt: now },
      }, { $set: { consumedAt: now } }, { session })
      return result.modifiedCount === 1
    },
  }
}
