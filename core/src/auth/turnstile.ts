import { isIP } from 'node:net'
import { utcClock, type Clock } from '../accounts/lifecycle'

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
    if (!response.ok) throw new Error('Turnstile verification unavailable')
    return response.json()
  }
}

export function turnstileValidator(
  verify: Siteverify, claim: (token: string, expiresAt: Date) => Promise<boolean>,
  hostname: string, clock: Clock = utcClock,
) {
  if (!hostname || hostname !== hostname.toLowerCase()) throw new Error('Invalid Turnstile hostname')
  return async (token: string, action: string, ip?: string) => {
    if (typeof token !== 'string' || !token || token.length > 2048 || !action || (ip && !isIP(ip))) return false
    try {
      const result = await verify(token, ip) as {
        success?: unknown; hostname?: unknown; action?: unknown; challenge_ts?: unknown
      } | null
      if (result?.success !== true || result.hostname !== hostname || result.action !== action ||
        typeof result.challenge_ts !== 'string') return false
      const issued = Date.parse(result.challenge_ts)
      const now = +clock.now()
      if (!Number.isFinite(issued) || issued > now || issued + lifetime <= now) return false
      return await claim(token, new Date(issued + lifetime))
    } catch { return false }
  }
}
