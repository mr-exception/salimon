import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { gameplayVersion } from '../gameplay-network/protocol'

/** How long operations can be named in a window after Core issued it. It has to stay well below the shortest retention
 * of an outcome (24 hours), so that every identity is closed long before its record can go. */
export const operationWindowMs = 60 * 60_000
/** A connection gets its next window long before its last one closes. */
export const operationWindowRenewalMs = 10 * 60_000
/** Room for a clock that was set back a little between two starts of Core. */
const clockSkewMs = 60_000

/** `new` may execute. `replay` can only find the outcome that it already has. */
export type OperationAdmission = 'new' | 'replay' | 'invalid'

/** Every operation is named inside a window that Core issued to one account, region and protocol version. The window is
 * part of the identity and proves itself, so nothing about it is stored and it stays valid through a restart. */
export function operationWindows(secret: Uint8Array, regionId: string, now: () => number, version: number = gameplayVersion) {
  const seal = (accountId: string, protocol: string, issued: string) => createHmac('sha256', secret)
    .update(JSON.stringify(['salimon.operation-window.v1', protocol, regionId, accountId, issued])).digest('base64url')
  return {
    issue(accountId: string) {
      // Two windows of one instant differ, so nobody can guess the next one.
      const protocol = String(version), issued = now().toString(36) + '-' + randomBytes(6).toString('hex')
      return ['w' + protocol, issued, seal(accountId, protocol, issued)].join(':')
    },
    admission(accountId: string, operationId: string): OperationAdmission {
      // Identities from before windows were random. Their outcomes stay readable, and nothing new can use such a name.
      if (!/^w\d+:/.test(operationId)) return 'replay'
      const [, protocol, issued, at, proof] = /^w(\d{1,6}):(([0-9a-z]{1,11})-[0-9a-f]{12}):([A-Za-z0-9_-]{43}):[A-Za-z0-9_-]{1,40}$/.exec(operationId) ?? []
      if (!protocol || !timingSafeEqual(Buffer.from(proof!), Buffer.from(seal(accountId, protocol, issued!)))) return 'invalid'
      const ageMs = now() - parseInt(at!, 36)
      return protocol === String(version) && ageMs >= -clockSkewMs && ageMs < operationWindowMs ? 'new' : 'replay'
    },
  }
}
