import type { ClientSession } from 'mongoose'
import type { Clock } from '../accounts/lifecycle'
import type { AdminRepository } from './repository'

export type AuditOutcome = 'succeeded' | 'denied' | 'failed'
export interface AuditEvent {
  /** A fixed word of Core, never something that a request brought. */
  readonly action: string
  readonly outcome: AuditOutcome
  readonly staffId?: string
  readonly target?: { readonly kind: string; readonly id: string }
  readonly requestId?: string
  /** What the member entered to explain a command. */
  readonly reason?: string
  /** Names a command once and for all, so that a repeated request finds this event instead of doing it again. */
  readonly operationId?: string
}

/** Who did what to which record. Apart from the reason of a command it takes no text of a request, so no secret or personal data can get in. */
export function adminAudit({ models }: Pick<AdminRepository, 'models'>, clock: Clock) {
  return {
    async record({ action, outcome, staffId, target, requestId, reason, operationId }: AuditEvent, session?: ClientSession) {
      if (!/^[a-z][a-z.-]{1,63}$/.test(action) || target && !(/^[a-z-]{1,32}$/.test(target.kind) && /^[\w:.-]{1,256}$/.test(target.id))) throw Error('Invalid audit event')
      const at = clock.now()
      await models.audit.create([{ at, action, outcome, staffId, targetKind: target?.kind, targetId: target?.id, requestId, reason, operationId }], { session })
      return at
    },
  }
}
export type AdminAudit = ReturnType<typeof adminAudit>
