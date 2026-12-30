import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { createConnection, Schema, type Connection, type ClientSession } from 'mongoose'
import type { CoreConfig } from '../config'
import { createIndex } from '../indexes'
import { accessChanges } from './access-changes'
import { normalizeEmail, normalizeUsername, utcClock, verificationDeadline, type Clock } from './lifecycle'
import { releaseExpired } from './provisional'

const id = { type: String, required: true, default: () => randomUUID() } as const
const ref = { type: String, required: true } as const
const date = { type: Date, required: true } as const
const options = { autoIndex: false, autoCreate: false, strict: 'throw' } as const

function repositories(connection: Connection) {
  const accounts = new Schema({
    _id: id, username: { ...ref, immutable: true }, usernameKey: { ...ref, immutable: true },
    emailKey: ref, createdAt: { ...date, immutable: true }, verificationDeadline: { ...date, immutable: true },
    emailVerifiedAt: Date, passwordHash: { type: String, select: false }, nextVerificationReminderAt: Date, verificationMailRequestedAt: Date, deletionDeadline: Date, deletionProofHash: { type: String, select: false }, termsVersion: ref, privacyVersion: ref,
    sessionRevision: Number,
    status: { type: String, enum: ['active', 'suspended', 'deleted'] as const, required: true },
  }, options)
  accounts.index({ usernameKey: 1 }, { name: 'v1_username_unique', unique: true })
  accounts.index({ emailKey: 1 }, { name: 'v1_email_unique', unique: true })
  accounts.index({ nextVerificationReminderAt: 1 }, { name: 'v4_verification_reminder_due', sparse: true })
  accounts.index({ status: 1, deletionDeadline: 1 }, { name: 'v1_deletion_due' })
  accounts.index({ emailVerifiedAt: 1, verificationDeadline: 1 }, { name: 'v7_unverified_expiry' })

  const identities = new Schema({ _id: id, accountId: ref, issuer: ref, subject: ref, createdAt: date }, options)
  identities.index({ issuer: 1, subject: 1 }, { name: 'v1_provider_subject_unique', unique: true })
  identities.index({ accountId: 1 }, { name: 'v1_account' })

  const sessions = new Schema({
    _id: id, accountId: ref, familyId: ref, refreshHash: ref, expiresAt: date, createdAt: date, revokedAt: Date, lastRefreshedAt: Date, identityId: String, identityRevision: Number, credentialRevision: Number,
  }, options)
  sessions.index({ refreshHash: 1 }, { name: 'v1_refresh_hash_unique', unique: true })
  sessions.index({ accountId: 1 }, { name: 'v1_account' })
  sessions.index({ expiresAt: 1 }, { name: 'v1_expiry_cleanup', expireAfterSeconds: 0 })

  const refreshReceipts = new Schema({
    _id: { type: String, required: true }, accountId: ref, sessionId: ref, familyId: ref,
    requestHash: ref, consumedAt: date, expiresAt: date,
  }, options)
  refreshReceipts.index({ expiresAt: 1 }, { name: 'v5_refresh_receipt_expiry', expireAfterSeconds: 0 })

  const oidcFlows = new Schema({
    _id: { type: String, required: true }, secretHash: ref, browserHash: ref, providerBinding: ref, kind: ref, expiresAt: date,
    accountId: String, sessionId: String, subject: String, email: String, emailVerified: Boolean, challengedLogin: Boolean, returnOrigin: String,
  }, options)
  oidcFlows.index({ secretHash: 1 }, { name: 'v6_oidc_secret', unique: true })
  oidcFlows.index({ expiresAt: 1 }, { name: 'v6_oidc_expiry', expireAfterSeconds: 0 })

  const tokens = new Schema({
    _id: id, accountId: String, sessionId: String, addressKey: String, slot: String, purpose: ref, tokenHash: ref,
    createdAt: date, expiresAt: date, consumedAt: Date,
  }, options)
  tokens.index({ tokenHash: 1 }, { name: 'v1_token_hash_unique', unique: true })
  tokens.index({ slot: 1 }, { name: 'v3_token_slot', unique: true, sparse: true })
  tokens.index({ accountId: 1, purpose: 1 }, { name: 'v1_account_purpose' })
  tokens.index({ expiresAt: 1 }, { name: 'v1_expiry_cleanup', expireAfterSeconds: 0 })

  const events = new Schema({ _id: id, accountId: String, kind: ref, createdAt: date }, options)
  events.index({ accountId: 1, createdAt: -1 }, { name: 'v1_account_time' })
  events.index({ createdAt: 1 }, { name: 'v1_audit_cleanup', expireAfterSeconds: 90 * 24 * 60 * 60 })

  const limits = new Schema({ _id: id, key: ref, count: { type: Number, required: true }, expiresAt: date, nextEligibleAt: Date }, options)
  limits.index({ key: 1 }, { name: 'v1_limit_key_unique', unique: true })
  limits.index({ expiresAt: 1 }, { name: 'v1_expiry_cleanup', expireAfterSeconds: 0 })

  const outbox = new Schema({
    _id: id, accountId: ref, kind: ref, createdAt: date, nextAttemptAt: date, leaseUntil: Date,
    attempts: { type: Number, required: true, default: 0 },
    payload: String, payloadExpiresAt: Date, leaseId: String, recipientKey: String,
    providerMessageId: String, outcome: String,
    status: { type: String, enum: ['pending', 'sent', 'failed'] as const, required: true },
  }, options)
  outbox.index({ status: 1, nextAttemptAt: 1, leaseUntil: 1 }, { name: 'v1_delivery_due' })

  outbox.index({ payloadExpiresAt: 1 }, { name: 'v2_payload_cleanup', expireAfterSeconds: 0 })
  outbox.index({ recipientKey: 1, status: 1 }, { name: 'v2_recipient_status' })
  const suppression = new Schema({
    _id: { type: String, required: true }, createdAt: date,
    reason: { type: String, enum: ['bounce', 'complaint'] as const, required: true },
  }, options)

  const recoveryRequests = new Schema({
    _id: id, kind: { type: String, enum: ['reset', 'reactivation'] as const, required: true },
    slot: { type: Number, required: true }, createdAt: date, expiresAt: date, payload: ref,
    // Keyed digests. Requests from before v8 have neither, so both indexes are sparse.
    identity: String, sourcePlace: String,
    attempts: Number, nextAttemptAt: Date,
  }, options)
  recoveryRequests.index({ kind: 1, slot: 1 }, { name: 'v1_recovery_capacity', unique: true })
  recoveryRequests.index({ identity: 1 }, { name: 'v8_recovery_identity', unique: true, sparse: true })
  recoveryRequests.index({ sourcePlace: 1 }, { name: 'v8_recovery_source', unique: true, sparse: true })
  recoveryRequests.index({ expiresAt: 1 }, { name: 'v1_recovery_expiry', expireAfterSeconds: 0 })

  const reservations = new Schema({ _id: { type: String, required: true } }, options)
  return {
    accounts: connection.model('Account', accounts, 'accounts'),
    identities: connection.model('Identity', identities, 'auth_identities'),
    sessions: connection.model('Session', sessions, 'sessions'),
    refreshReceipts: connection.model('RefreshReceipt', refreshReceipts, 'refresh_receipts'),
    oidcFlows: connection.model('OidcFlow', oidcFlows, 'oidc_flows'),
    tokens: connection.model('Token', tokens, 'auth_tokens'),
    events: connection.model('AuthEvent', events, 'auth_events'),
    limits: connection.model('RateLimit', limits, 'rate_limits'),
    recoveryRequests: connection.model('RecoveryRequest', recoveryRequests, 'recovery_requests'),
    outbox: connection.model('MailOutbox', outbox, 'mail_outbox'),
    suppression: connection.model('MailSuppression', suppression, 'mail_suppression'),
    reservations: connection.model('UsernameReservation', reservations, 'username_reservations'),
  }
}

export async function openAccountRepository(
  config: Pick<CoreConfig, 'mongodbUri' | 'mongodbDatabase'>,
  clock: Clock = utcClock,
) {
  const connection = createConnection()
  try {
    await connection.openUri(config.mongodbUri, {
      dbName: config.mongodbDatabase, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 3000,
    })
  } catch (error) {
    await connection.close()
    throw error
  }

  const models = repositories(connection)
  const access = accessChanges()
  return {
    models,
    database: connection.db!,
    /** Be told about every transaction that can take access away, from before its write until after its end. */
    onAccessChange: access.listen,
    close: () => connection.close(),
    async verifyRuntimeSchema() {
      const hello = await connection.db!.command({ hello: 1 })
      if (!hello.setName || hello.isWritablePrimary !== true) {
        throw Object.assign(Error('Writable account replica unavailable'), { code: hello.setName ? 'NO_WRITABLE_PRIMARY' : 'NOT_REPLICA_SET' })
      }
      for (const model of Object.values(models)) {
        const installed = await model.collection.listIndexes().toArray()
        for (const [key, expected] of model.schema.indexes()) {
          const actual = installed.find(index => index.name === expected.name)
          if (!actual || !isDeepStrictEqual(Object.entries(actual.key), Object.entries(key)) ||
              !!actual.unique !== !!expected.unique || !!actual.sparse !== !!expected.sparse ||
              actual.expireAfterSeconds !== expected.expireAfterSeconds || actual.partialFilterExpression) {
            // Both names are fixed in the schemas above.
            throw Object.assign(Error(`Account schema requires explicit provisioning of ${expected.name} in ${model.collection.collectionName}`),
              { code: 'SCHEMA_OUTDATED' })
          }
        }
      }
    },
    // Additive and idempotent. Existing indexes are never dropped implicitly.
    async applyIndexes(signal?: AbortSignal) {
      // Not through the models: Mongoose holds their commands back while the connection is lost.
      const db = connection.db!
      for (const { collection: { collectionName }, schema } of Object.values(models)) {
        signal?.throwIfAborted()
        await db.createCollection(collectionName)
        for (const [key, options] of schema.indexes()) {
          await createIndex(db.collection(collectionName), key as Record<string, 1 | -1>, options, signal)
        }
      }
    },
    transaction<T>(work: (session: ClientSession) => Promise<T>) {
      return access.track(begin => connection.transaction(session => { begin(session); return work(session) }, {
        readPreference: 'primary', readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' },
      }))
    },
    findUnexpiredSession(id: string) {
      return models.sessions.findOne({ _id: id, revokedAt: null, expiresAt: { $gt: clock.now() } }).lean().exec()
    },
    findUnexpiredToken(tokenHash: string, purpose: string) {
      return models.tokens.findOne({
        tokenHash, purpose, consumedAt: null, expiresAt: { $gt: clock.now() },
      }).lean().exec()
    },
    async insertAccount(input: {
      username: string
      email: string
      termsVersion: string
      privacyVersion: string
    }, session: ClientSession) {
      if (!session.inTransaction()) throw new Error('Account insert requires a transaction')
      const usernameKey = normalizeUsername(input.username)
      const emailKey = normalizeEmail(input.email)
      const createdAt = clock.now()
      await releaseExpired(models, usernameKey, emailKey, createdAt, session)
      await models.reservations.create([{ _id: usernameKey }], { session })
      const [account] = await models.accounts.create([{
        username: input.username, usernameKey, emailKey, createdAt, verificationDeadline: verificationDeadline(createdAt),
        termsVersion: input.termsVersion, privacyVersion: input.privacyVersion, status: 'active',
      }], { session })
      return account
    },
  }
}
