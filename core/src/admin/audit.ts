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
}

/** Who did what to which record. It takes no other text, so no secret or personal data can get in. */
export function adminAudit({ models }: Pick<AdminRepository, 'models'>, clock: Clock) {
  return {
    async record({ action, outcome, staffId, target, requestId }: AuditEvent, session?: ClientSession) {
      if (!/^[a-z][a-z.-]{1,63}$/.test(action) || target && !(/^[a-z-]{1,32}$/.test(target.kind) && /^[\w:.-]{1,256}$/.test(target.id))) throw Error('Invalid audit event')
      await models.audit.create([{ at: clock.now(), action, outcome, staffId, targetKind: target?.kind, targetId: target?.id, requestId }], { session })
    },
  }
}
export type AdminAudit = ReturnType<typeof adminAudit>
