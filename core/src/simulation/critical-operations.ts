import type { ClientSession, Db } from 'mongodb'
import { simulationId } from './scheduler'

const dayMs = 86_400_000
const committedWindowMs = 7 * dayMs
const sequenceWidth = 40
const operationVersion = 1

export const checkpointSequence = (sequence: string) =>
  typeof sequence === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(sequence)

export interface CriticalIdentity {
  readonly scope: string
  readonly operationId: string
  /** Integrity digest of the server-normalized operation intent. */
  readonly intentDigest: string
  /** The identity can no longer name a new operation. It only finds the outcome that it already has. */
  readonly replayOnly?: boolean
}

/** What one operation changes in a second region. It settles in the same transaction, in the sequence of that region. */
export interface OutcomeElsewhere {
  readonly regionId: string
  readonly tick: string
  readonly identity: CriticalIdentity
  readonly recovery: string
}

export type CriticalOutcome =
  | { readonly kind: 'committed'; readonly receipt: string; readonly recovery: string; readonly elsewhere?: OutcomeElsewhere }
  | { readonly kind: 'rejected'; readonly receipt: string }

/** Thrown by a domain commit to refuse the operation. The owner rolls back every write made by the
 * attempt and records the definitive rejection separately. Any other error is an infrastructure failure.
 */
export class OperationRejected extends Error {}

export type CriticalResult =
  | { readonly kind: 'committed'; readonly receipt: string; readonly sequence: string; readonly recovery?: string }
  | { readonly kind: 'rejected'; readonly receipt: string }
  | { readonly kind: 'expired' | 'conflict' }

interface Marker {
  readonly _id: string
  readonly version: number
  readonly intentDigest: string
  readonly kind: CriticalOutcome['kind']
  readonly sequence?: string
  readonly expiresAt: Date
  /** MongoDB removes the marker at this time. Markers from before operation windows do not have it. They have to stay,
   * because only their presence keeps their identities from being used again. */
  readonly removeAt?: Date
}

interface RetryReceipt {
  readonly _id: string
  readonly receipt: string
  readonly expiresAt: Date
}

interface Event {
  readonly _id: string
  readonly version: number
  readonly regionId: string
  readonly sequenceKey: string
  readonly tick: string
  readonly recovery: string
}

const markerKey = (regionId: string, scope: string, operationId: string) => JSON.stringify([regionId, scope, operationId])
const sequenceKey = (sequence: string) => sequence.padStart(sequenceWidth, '0')
const sequenceFromKey = (key: string) => BigInt(key).toString()

function requireTransaction(session: ClientSession) {
  if (!session.inTransaction()) throw Error('Critical operation requires the fenced transaction')
}

export async function migrateCriticalOperations(db: Db) {
  await db.collection('simulation_critical_receipts').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
  await db.collection('simulation_critical_operations').createIndex({ removeAt: 1 }, { expireAfterSeconds: 0 })
  await db.collection('simulation_critical_events').createIndex({ regionId: 1, sequenceKey: 1 }, { unique: true })
}

/** Which of some regions already decided an operation. A player can ask again from another region. If several refused it and
 * one carried it out, that one counts. */
export async function decidingRegion(db: Db, regionIds: readonly string[], scope: string, operationId: string) {
  const keys = regionIds.map(regionId => markerKey(regionId, scope, operationId))
  const found = await db.collection<Marker>('simulation_critical_operations').findOne({ _id: { $in: keys } }, { projection: { _id: 1 }, sort: { kind: 1 } })
  return found ? regionIds[keys.indexOf(found._id)] : undefined
}

/** Only the scheduler's fenced transaction may change canonical state or the regional sequence. */
export function criticalOperations(db: Db) {
  const regions = db.collection<{ _id: string; version: number; sequence: string }>('simulation_critical_sequences')
  const markers = db.collection<Marker>('simulation_critical_operations')
  const receipts = db.collection<RetryReceipt>('simulation_critical_receipts')
  const events = db.collection<Event>('simulation_critical_events')

  async function clock(regionId: string, session: ClientSession) {
    requireTransaction(session)
    const row = await regions.aggregate<{ version: number; sequence: string; now: Date }>([
      { $match: { _id: regionId } },
      { $project: { version: 1, sequence: 1, now: '$$NOW' } },
    ], { session }).next()
    if (!row || row.version !== operationVersion || !checkpointSequence(row.sequence) ||
        !(row.now instanceof Date) || !Number.isFinite(row.now.getTime())) {
      throw Error('Invalid regional critical-operation sequence')
    }
    return row
  }

  return {
    async initialize(regionId: string, session: ClientSession) {
      requireTransaction(session)
      if (!simulationId(regionId)) throw Error('Invalid critical-operation region')
      const existing = await regions.findOne({ _id: regionId }, { session })
      if (existing || await events.findOne({ regionId }, { session, projection: { _id: 1 } })) {
        throw Error('Critical-operation region is already initialized')
      }
      await regions.insertOne({ _id: regionId, version: operationVersion, sequence: '0' }, { session })
    },

    async settle(regionId: string, tick: string, identity: CriticalIdentity, session: ClientSession,
      execute: () => Promise<CriticalOutcome>): Promise<CriticalResult> {
      requireTransaction(session)
      const { operationId, scope, intentDigest, replayOnly } = identity
      if (!simulationId(regionId) || !checkpointSequence(tick) || !simulationId(operationId) ||
          !simulationId(scope) || typeof intentDigest !== 'string' || !/^[a-f0-9]{64}$/.test(intentDigest)) {
        throw Error('Invalid critical operation identity')
      }
      const key = markerKey(regionId, scope, operationId)
      const prior = await markers.findOne({ _id: key }, { session })
      const before = await clock(regionId, session)
      if (prior) {
        if (prior.version !== operationVersion || !(prior.expiresAt instanceof Date) ||
            !Number.isFinite(prior.expiresAt.getTime()) || !['committed', 'rejected'].includes(prior.kind) ||
            (prior.kind === 'committed' && !checkpointSequence(prior.sequence!))) {
          throw Error('Invalid critical operation marker')
        }
        if (prior.intentDigest !== intentDigest) return { kind: 'conflict' }
        if (before.now >= prior.expiresAt) return { kind: 'expired' }
        const retry = await receipts.findOne({ _id: key }, { session })
        if (!retry || typeof retry.receipt !== 'string' || !(retry.expiresAt instanceof Date) ||
            retry.expiresAt.getTime() !== prior.expiresAt.getTime()) throw Error('Missing critical operation receipt')
        return prior.kind === 'committed'
          ? { kind: 'committed', sequence: prior.sequence!, receipt: retry.receipt }
          : { kind: 'rejected', receipt: retry.receipt }
      }

      // The record is gone or never existed. Both mean that nothing can happen under this name any more.
      if (replayOnly) return { kind: 'expired' }

      const result = await execute()
      if (typeof result.receipt !== 'string' || (result.kind !== 'committed' && result.kind !== 'rejected') ||
          (result.kind === 'committed' && typeof result.recovery !== 'string')) {
        throw Error('Invalid critical operation outcome')
      }
      const { now } = await clock(regionId, session)
      const expiresAt = new Date(now.getTime() + (result.kind === 'committed' ? committedWindowMs : dayMs))
      const marker = { _id: key, version: operationVersion, intentDigest, kind: result.kind, expiresAt, removeAt: expiresAt }
      await receipts.insertOne({ _id: key, receipt: result.receipt, expiresAt }, { session })
      if (result.kind === 'rejected') {
        await markers.insertOne(marker, { session })
        return result
      }

      const sequence = (BigInt(before.sequence) + 1n).toString()
      if (!checkpointSequence(sequence)) throw Error('Critical-operation sequence exhausted')
      const next = sequenceKey(sequence)
      const updated = await regions.updateOne({ _id: regionId, sequence: before.sequence }, { $set: { sequence } }, { session })
      if (updated.modifiedCount !== 1) throw Error('Critical-operation sequence changed')
      await events.insertOne({ _id: JSON.stringify([regionId, next]), version: operationVersion,
        regionId, sequenceKey: next, tick, recovery: result.recovery }, { session })
      await markers.insertOne({ ...marker, sequence }, { session })
      return { kind: 'committed', receipt: result.receipt, recovery: result.recovery, sequence }
    },

    /** For a migration that holds the owner fence: change the recovery records that a checkpoint does not cover yet. */
    async rewrite(regionId: string, watermark: string, change: (recovery: string) => string, session: ClientSession) {
      requireTransaction(session)
      if (!checkpointSequence(watermark)) throw Error('Invalid checkpoint operation barrier')
      const later = await events.find({ regionId, sequenceKey: { $gt: sequenceKey(watermark) } }, { session }).toArray()
      for (const { _id, recovery } of later) {
        const next = change(recovery)
        if (next !== recovery) await events.updateOne({ _id }, { $set: { recovery: next } }, { session })
      }
    },

    /** Remove the oldest recovery records that every retained checkpoint already covers. A later call goes on from there. */
    async compact(regionId: string, watermark: string, limit: number, session: ClientSession) {
      requireTransaction(session)
      if (!checkpointSequence(watermark)) throw Error('Invalid checkpoint operation barrier')
      const covered = await events.find({ regionId, sequenceKey: { $lte: sequenceKey(watermark) } }, { session, projection: { _id: 1 } })
        .sort({ sequenceKey: 1 }).limit(limit).toArray()
      if (covered.length) await events.deleteMany({ _id: { $in: covered.map(({ _id }) => _id) } }, { session })
      return covered.length
    },

    async reconcile<State>(regionId: string, watermark: string, checkpointTick: string, activationTick: string,
      state: State, session: ClientSession,
      apply: (state: State, recovery: string, tick: string, session: ClientSession) => Promise<State>) {
      if (!checkpointSequence(watermark) || !checkpointSequence(checkpointTick) ||
          !checkpointSequence(activationTick) || BigInt(checkpointTick) > BigInt(activationTick)) {
        throw Error('Invalid checkpoint operation barrier')
      }
      const current = (await clock(regionId, session)).sequence
      if (BigInt(watermark) > BigInt(current)) throw Error('Checkpoint is ahead of durable operations')
      let previous = BigInt(watermark)
      let previousTick = BigInt(checkpointTick)
      const cursor = events.find({ regionId, sequenceKey: { $gt: sequenceKey(watermark) } }, { session })
        .sort({ sequenceKey: 1 })
      try {
        for await (const event of cursor) {
          const expected = sequenceKey((previous + 1n).toString())
          if (event.version !== operationVersion || event._id !== JSON.stringify([regionId, expected]) ||
              event.sequenceKey !== expected || !checkpointSequence(event.tick) || typeof event.recovery !== 'string' ||
              BigInt(event.tick) < previousTick || BigInt(event.tick) > BigInt(activationTick)) {
            throw Error('Invalid critical-operation history')
          }
          state = await apply(state, event.recovery, event.tick, session)
          previous = BigInt(sequenceFromKey(event.sequenceKey))
          previousTick = BigInt(event.tick)
        }
      } finally { await cursor.close() }
      if (previous !== BigInt(current)) throw Error('Incomplete critical-operation history')
      return { state, watermark: current }
    },
  }
}
