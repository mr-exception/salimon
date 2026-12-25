import type { ClientSession, Db } from 'mongodb'
import type { Loot, LootOutcome } from '../characters/loot-custody'
import { validateCarriedStock } from '../characters/provisioning'
import { assertLifecycleFrame, requireLifecycleIds, RunPersistence, type LifecycleAuthority,
  type LifecycleCommand } from '../characters/run-persistence'
import { nonnegative, shipTransaction } from '../ship/ship-custody'
import { exactLoot } from './physical-recovery'
import { gradePart, type Wreck } from '../wrecks/terminal-conversion'
import { checkPolicyVersion, lootSubjects, type LootRetention, type Valuation } from './valuation'

type CleanupContext = Omit<LifecycleCommand<never>, 'intent'>
interface ExpiryRequest {
  readonly lootId: string
  readonly revision: number
  readonly policyDigest: string
}

interface WreckExpiryRequest {
  readonly wreckId: string
  readonly policyDigest: string
}

export function openLootRetention(db: Db, policy: LootRetention, authority: LifecycleAuthority) {
  const collection = db.collection<LootOutcome>('character_loot_outcomes')
  const wrecks = db.collection<Wreck>('wreck_custody')
  const runs = new RunPersistence(db, authority, validateCarriedStock)

  const due = ({ canExpire, expiresAtTick }: Valuation, { tick }: CleanupContext) => {
    if (!canExpire || expiresAtTick === null || BigInt(tick.tick) < BigInt(expiresAtTick)) throw Error('Loot protected or not yet expired')
  }

  /** The exact contents that a public container still holds. */
  function contentsOf(row: LootOutcome) {
    const stock = row.recovery?.remaining ?? row
    const contents = exactLoot(stock.items, stock.equipment)
    if (!contents.grams || stock.grams !== contents.grams) throw Error('Invalid public loot for expiry')
    checkPolicyVersion(policy, row.recovery?.valuation)
    return contents
  }

  /** End public custody. The record keeps what it held. */
  async function retire(row: LootOutcome, contents: Loot, valuation: Valuation, { tick, operationId }: CleanupContext, session: ClientSession) {
    const revision = (row.recovery?.revision ?? 0) + 1
    if (!nonnegative(revision)) throw Error('Loot revision changed')
    const recovery: NonNullable<LootOutcome['recovery']> = { revision, status: 'expired', remaining: { items: {}, equipment: [], grams: 0 },
      valuation, expiry: { tick, operationId, contents } }
    const changed = await collection.updateOne({ _id: row._id, version: 1, ...(row.recovery ?
      { 'recovery.revision': row.recovery.revision, 'recovery.status': 'public' } : { recovery: { $exists: false } }) },
    { $set: { recovery } }, { session })
    if (changed.modifiedCount !== 1) throw Error('Loot custody changed')
    return revision
  }

  return {
    /** Explicit maintenance command scoped to the current verified region owner. */
    expire(context: CleanupContext, request: ExpiryRequest) {
      requireLifecycleIds(request.lootId)
      if (!nonnegative(request.revision) || request.policyDigest !== policy.digest) throw Error('Stale retention request')
      return runs.execute({ ...context, intent: { kind: 'expire-loot', ...request } }, async (records, command) => {
        const row = await collection.findOne({ _id: command.intent.lootId, version: 1 }, { session: records.session })
        if (!row || row.frame.regionId !== command.regionId || row.frame.kind === 'wreck-local' || (row.recovery && row.recovery.status !== 'public')) {
          throw Error('Public loot unavailable for expiry')
        }
        const revision = row.recovery?.revision ?? 0
        if (revision !== command.intent.revision) throw Error('Loot revision changed')
        await records.verifyFrame(row.frame)
        const contents = contentsOf(row)
        const valuation = policy.evaluate(lootSubjects(contents), row.tick.tick)
        due(valuation, command)
        const next = await retire(row, contents, valuation, command, records.session)
        return { lootId: row._id, revision: next, policyVersion: valuation.policyVersion,
          expiryTick: command.tick.tick, expiredGrams: contents.grams }
      })
    },

    /** End a wreck together with everything in it. Both share the grade of the whole and the age of the wreck. */
    expireWreck(context: CleanupContext, request: WreckExpiryRequest) {
      requireLifecycleIds(request.wreckId)
      if (request.policyDigest !== policy.digest) throw Error('Stale retention request')
      return runs.execute({ ...context, intent: { kind: 'expire-wreck', ...request } }, async ({ session }, command) => {
        const { wreckId } = command.intent
        const wreck = await wrecks.findOne({ _id: wreckId, version: 1, regionId: command.regionId, expiry: { $exists: false } }, { session })
        if (!wreck) throw Error('Wreck unavailable for expiry')
        const rows = await collection.find({ version: 1, 'frame.kind': 'wreck-local', 'frame.supportId': wreckId,
          $or: [{ recovery: { $exists: false } }, { 'recovery.status': 'public' }] }, { session }).toArray()
        const held = rows.map(row => ({ row, contents: contentsOf(row) }))
        const valuation = policy.evaluate([...wreck.parts.map(gradePart), ...held.flatMap(({ contents }) => lootSubjects(contents))], wreck.tick.tick)
        due(valuation, command)
        for (const { row, contents } of held) await retire(row, contents, valuation, command, session)
        const { tick, operationId } = command
        const changed = await wrecks.updateOne({ _id: wreckId, expiry: { $exists: false } }, { $set: { expiry: { tick, operationId, valuation } } }, { session })
        if (changed.modifiedCount !== 1) throw Error('Wreck custody changed')
        return { wreckId, policyVersion: valuation.policyVersion, expiryTick: tick.tick,
          expiredGrams: held.reduce((sum, { contents }) => sum + contents.grams, 0) }
      })
    },

    /** Read-only regional pressure metrics. Capacity pressure never grants deletion authority. */
    measure(regionId: string) {
      requireLifecycleIds(regionId)
      return db.client.withSession(session => session.withTransaction(async () => {
        let records = 0, grams = 0, protectedRecords = 0, unresolved = 0
        const grades: Record<string, number> = Object.create(null)
        const rows = collection.find({ version: 1, 'frame.regionId': regionId, 'frame.kind': { $ne: 'wreck-local' },
          $or: [{ recovery: { $exists: false } }, { 'recovery.status': 'public' }] }, { session })
        for await (const row of rows) {
          assertLifecycleFrame(row.frame)
          const stock = row.recovery?.remaining ?? row
          const contents = exactLoot(stock.items, stock.equipment)
          if (!contents.grams || contents.grams !== stock.grams) throw Error('Invalid public loot in metrics')
          checkPolicyVersion(policy, row.recovery?.valuation)
          const valuation = policy.evaluate(lootSubjects(contents), row.tick.tick)
          if (valuation.grade) grades[valuation.grade] = (grades[valuation.grade] ?? 0) + 1
          else unresolved++
          records++
          grams += contents.grams
          if (!valuation.canExpire) protectedRecords++
        }
        if (!nonnegative(records) || !nonnegative(grams)) throw Error('Loot pressure is beyond exact range')
        return { regionId, policyVersion: policy.version, records, grams, grades, unresolved, protectedRecords,
          overRecordBudget: records > policy.pressure.records, overMassBudget: grams > policy.pressure.grams }
      }, shipTransaction))
    },
  }
}
