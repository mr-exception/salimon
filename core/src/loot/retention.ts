import type { Db } from 'mongodb'
import type { LootOutcome } from '../characters/loot-custody'
import { validateCarriedStock } from '../characters/provisioning'
import { assertLifecycleFrame, requireLifecycleIds, RunPersistence, type LifecycleAuthority,
  type LifecycleCommand } from '../characters/run-persistence'
import { nonnegative, shipTransaction } from '../ship/ship-custody'
import { exactLoot } from './physical-recovery'
import { checkPolicyVersion, lootSubjects, type LootRetention } from './valuation'

type CleanupContext = Omit<LifecycleCommand<never>, 'intent'>
interface ExpiryRequest {
  readonly lootId: string
  readonly revision: number
  readonly policyDigest: string
}

export function openLootRetention(db: Db, policy: LootRetention, authority: LifecycleAuthority) {
  const collection = db.collection<LootOutcome>('character_loot_outcomes')
  const runs = new RunPersistence(db, authority, validateCarriedStock)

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
        if (revision !== command.intent.revision || !nonnegative(revision + 1)) throw Error('Loot revision changed')
        await records.verifyFrame(row.frame)
        const stock = row.recovery?.remaining ?? row
        const contents = exactLoot(stock.items, stock.equipment)
        if (!contents.grams || stock.grams !== contents.grams) throw Error('Invalid public loot for expiry')
        checkPolicyVersion(policy, row.recovery?.valuation)
        const valuation = policy.evaluate(lootSubjects(contents), row.tick.tick)
        if (!valuation.canExpire || valuation.expiresAtTick === null ||
            BigInt(command.tick.tick) < BigInt(valuation.expiresAtTick)) throw Error('Loot protected or not yet expired')
        const recovery: NonNullable<LootOutcome['recovery']> = { revision: revision + 1, status: 'expired', remaining: { items: {}, equipment: [], grams: 0 },
          valuation, expiry: { tick: command.tick, operationId: command.operationId, contents } }
        const changed = await collection.updateOne({ _id: row._id, version: 1, ...(row.recovery ?
          { 'recovery.revision': revision, 'recovery.status': 'public' } : { recovery: { $exists: false } }) },
        { $set: { recovery } }, { session: records.session })
        if (changed.modifiedCount !== 1) throw Error('Loot custody changed')
        return { lootId: row._id, revision: recovery.revision, policyVersion: valuation.policyVersion,
          expiryTick: command.tick.tick, expiredGrams: contents.grams }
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
