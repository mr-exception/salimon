import { isIP } from 'node:net'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { overloadCause } from '../admission'
import { log, occasionalLog } from '../log'

type Siteverify = (token: string, ip?: string) => Promise<unknown>
const lifetime = 300_000

export function turnstileSiteverify(secret: string, request: typeof fetch = fetch): Siteverify {
  if (!secret.trim()) throw new Error('Invalid Turnstile configuration')
  return async (token, ip) => {
    const body = new URLSearchParams({ secret, response: token })
    if (ip) body.set('remoteip', ip)
    const response = await request('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body, signal: AbortSignal.timeout(5000), redirect: 'error',
    })
    if (!response.ok) throw new Error(`Turnstile answered ${response.status}`)
    return response.json()
  }
}

export function turnstileValidator(
  verify: Siteverify, claim: (token: string, expiresAt: Date) => Promise<boolean>,
  hostname: string, clock: Clock = utcClock,
) {
  if (!hostname || hostname !== hostname.toLowerCase()) throw new Error('Invalid Turnstile hostname')
  const logRefusal = occasionalLog()
  return async (token: string, action: string, ip?: string) => {
    if (typeof token !== 'string' || !token || token.length > 2048 || !action || (ip && !isIP(ip))) return false
    try {
      const result = await verify(token, ip) as {
        success?: unknown; 'error-codes'?: unknown; hostname?: unknown; action?: unknown; challenge_ts?: unknown
      } | null
      const refuse = (reason: string, fields = {}) => {
        logRefusal(reason, 'warn', 'core.captcha_refused', { reason, action, ...fields })
        return false
      }
      if (result?.success !== true) {
        // The codes tell a wrong secret, which stops everybody, from one player's bad answer.
        const codes = result?.['error-codes']
        return refuse('unsuccessful', { codes: Array.isArray(codes)
          ? codes.filter(code => typeof code === 'string' && /^[a-z-]{1,40}$/.test(code)).slice(0, 8) : [] })
      }
      if (result.hostname !== hostname) return refuse('hostname')
      if (result.action !== action || typeof result.challenge_ts !== 'string') return refuse('action')
      const issued = Date.parse(result.challenge_ts)
      const now = +clock.now()
      if (!Number.isFinite(issued) || issued > now || issued + lifetime <= now) return refuse('time')
      return await claim(token, new Date(issued + lifetime))
    } catch (error) {
      // Nobody checked the answer, so it is neither right nor wrong.
      if (overloadCause(error)) throw error
      log('error', 'core.captcha_check_failed', { action }, error)
      return false
    }
  }
}
