import { randomUUID } from 'node:crypto'
import { Schema, type ClientSession, type Connection } from 'mongoose'
import type { openAccountRepository } from '../accounts/repository'
import { applySchemaIndexes, verifySchemaIndexes } from '../indexes'
import { adminListIndexes } from './indexes'
import { staffRoles } from './permissions'

const id = { type: String, required: true, default: () => randomUUID() } as const
const ref = { type: String, required: true } as const
const date = { type: Date, required: true } as const
const options = { autoIndex: false, autoCreate: false, strict: 'throw' } as const

export const auditRetentionDays = 365

function repositories(connection: Connection) {
  const staff = new Schema({
    _id: id, name: { ...ref, immutable: true }, role: { type: String, enum: staffRoles, required: true },
    status: { type: String, enum: ['active', 'disabled'] as const, required: true }, createdAt: { ...date, immutable: true },
    /** Raised by everything that ends the sessions of this member, by each new session and by each command of the member. Two of these can therefore never pass each other. */
    revision: { type: Number, required: true, default: 0 },
    // Neither exists before the enrollment and after a reset.
    passwordHash: { type: String, select: false }, mfaSecret: { type: String, select: false },
    /** The newest time step whose code was used. An older or equal one is never accepted again. */
    mfaStep: { type: Number, select: false }, recoveryHashes: { type: [String], select: false, default: undefined },
    enrollmentHash: { type: String, select: false }, enrollmentExpiresAt: { type: Date, select: false },
  }, options)
  staff.index({ name: 1 }, { name: 'v1_staff_name_unique', unique: true })
  staff.index({ enrollmentHash: 1 }, { name: 'v1_staff_enrollment_unique', unique: true, sparse: true })

  const sessions = new Schema({
    _id: id, tokenHash: ref, staffId: ref, createdAt: date,
    /** `password` waits for the second factor, and `enrollment` for the first code of a new one. Neither can do anything else. */
    stage: { type: String, enum: ['password', 'enrollment', 'active'] as const, required: true },
    /** The end without another request, which is never later than `endsAt`. */
    expiresAt: date, endsAt: date, verifiedAt: Date,
    // Only for `enrollment`. The staff record takes them over with the first valid code.
    enrollmentHash: { type: String, select: false }, passwordHash: { type: String, select: false }, mfaSecret: { type: String, select: false },
  }, options)
  sessions.index({ tokenHash: 1 }, { name: 'v1_staff_token_unique', unique: true })
  sessions.index({ staffId: 1 }, { name: 'v1_staff_sessions' })
  sessions.index({ expiresAt: 1 }, { name: 'v1_staff_session_expiry', expireAfterSeconds: 0 })

  const audit = new Schema({
    _id: id, at: date, staffId: String, action: ref, targetKind: String, targetId: String,
    outcome: { type: String, enum: ['succeeded', 'denied', 'failed'] as const, required: true }, requestId: String,
    reason: String, operationId: String,
  }, options)
  audit.index({ at: 1 }, { name: 'v1_admin_audit_retention', expireAfterSeconds: auditRetentionDays * 24 * 60 * 60 })

  audit.index({ operationId: 1 }, { name: 'v1_admin_audit_operation_unique', unique: true, sparse: true })
  // For the audit log, which is sorted by time with each of its filters.
  audit.index({ at: 1, _id: 1 }, { name: 'v1_admin_audit_time' })
  for (const field of ['outcome', 'action', 'staffId', 'targetId']) audit.index({ [field]: 1, at: 1, _id: 1 }, { name: `v1_admin_audit_${field}` })

  const limits = new Schema({ _id: id, key: ref, count: { type: Number, required: true }, expiresAt: date, nextEligibleAt: Date }, options)
  limits.index({ key: 1 }, { name: 'v1_admin_limit_key_unique', unique: true })
  limits.index({ expiresAt: 1 }, { name: 'v1_admin_limit_expiry', expireAfterSeconds: 0 })

  return {
    staff: connection.model('AdminStaff', staff, 'admin_staff'),
    sessions: connection.model('AdminSession', sessions, 'admin_sessions'),
    audit: connection.model('AdminAudit', audit, 'admin_audit'),
    limits: connection.model('AdminLimit', limits, 'admin_limits'),
  }
}

/** Staff records use the connection of the accounts and nothing else of them. */
export function adminRepository({ connection }: Pick<Awaited<ReturnType<typeof openAccountRepository>>, 'connection'>) {
  const models = repositories(connection)
  const indexed = [...Object.values(models), ...adminListIndexes]
  return {
    models,
    /** Records of other owners, only to be read through `read.ts`. */
    records: connection.db!,
    applyIndexes: (signal?: AbortSignal) => applySchemaIndexes(connection.db!, indexed, signal),
    verifyRuntimeSchema: () => verifySchemaIndexes(connection.db!, indexed, 'Admin'),
    transaction<T>(work: (session: ClientSession) => Promise<T>) {
      return connection.transaction(work, { readPreference: 'primary', readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } })
    },
  }
}
export type AdminRepository = ReturnType<typeof adminRepository>
