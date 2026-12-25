import type { ClientSession, Db } from 'mongodb'
import { accountEligibility, utcClock, type Clock } from '../accounts/lifecycle'
import type { Loot, LootOutcome } from '../characters/loot-custody'
import { gameplayCommand, gameplayRuns, openPresence, ownedRun, type GameplayContext, type Presence,
  type Run } from '../characters/presence'
import { assertLifecycleFrame, requireLifecycleIds, type LifecycleAuthority, type LifecycleFrame } from '../characters/run-persistence'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { equipmentMass, type EquipmentState, type GearInstance } from '../crafting/equipment'
import { addCountItem, countItemDefinition, resourceInventoryUsage, type ResourceInventory } from '../crafting/resourceInventory'
import { nonnegative, shipTransaction, verifyShipTick } from '../ship/ship-custody'
import { checkPolicyVersion, lootSubjects, type LootRetention } from './valuation'

interface InspectRequest {
  readonly lootId: string
  readonly runId: string
  readonly presenceRevision: number
}

type Pick = { readonly definitionId: string; readonly count: number } | { readonly instanceId: string }
interface TakeRequest extends InspectRequest {
  readonly lootRevision: number
  readonly carriedRevision: number
  readonly item: Pick
}

interface Interaction {
  readonly frame: LifecycleFrame
  readonly tick: GameplayContext['tick']
  /** Where the actor is now, when the owner keeps newer positions than the run's last anchor. */
  readonly actor?: LifecycleFrame
}

export interface LootRecoveryPorts extends LifecycleAuthority {
  readonly retention?: LootRetention
  /**
   * Resolve the live cache pose and test physical access and reach from the actor's current pose.
   * For surface/ship-local caches use the actual support transform; for open-space caches evolve
   * the committed motion under the region's verified physics. Return null if any proof is missing.
   * In take mode lock mutable world facts in the transaction. Inspection must only read.
   */
  resolveReach(run: Run, loot: LootOutcome, context: GameplayContext, session: ClientSession,
    mode: 'inspect' | 'take'): Promise<Interaction | null>
}

function equipmentState(instances: readonly GearInstance[], current?: EquipmentState): EquipmentState {
  return { ...current, version: 1, generation: instances.reduce((generation, item) =>
    Math.max(generation, Number(item.id.split(':')[1])), current?.generation ?? 0), instances }
}

export function exactLoot(items: Loot['items'], equipment: Loot['equipment']): Loot {
  const countMass = Object.entries(items).reduce((grams, [id, count]) => {
    if (!Number.isSafeInteger(count) || count <= 0) throw Error('Invalid loot count')
    return grams + count * countItemDefinition(WHOLE_ITEM_CATALOG, id).gramsPerItem
  }, 0)
  if (equipment.some(item => !['equipped', 'inventory', 'installed'].includes(item.location.kind))) {
    throw Error('Invalid loot equipment location')
  }
  const mass = equipmentMass(equipmentState(equipment))
  const grams = countMass + mass.carriedGrams + mass.equippedGrams
  if (!nonnegative(grams)) throw Error('Invalid loot mass')
  return { items, equipment, grams }
}

function select(inventory: ResourceInventory, loot: Loot, item: Pick) {
  const items = { ...loot.items }
  let equipment = loot.equipment
  const previous = resourceInventoryUsage(inventory, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  if ('definitionId' in item) {
    const { definitionId, count } = item
    const available = Object.hasOwn(items, definitionId) ? items[definitionId]! : 0
    if (available < count) throw Error('Requested loot count unavailable')
    inventory = addCountItem(inventory, definitionId, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
    if (available === count) delete items[definitionId]
    else items[definitionId] = available - count
  } else {
    const root = equipment.find(gear => gear.id === item.instanceId)
    if (!root || root.location.kind === 'installed') throw Error('Recover installed equipment with its suit')
    const selected = equipment.filter(gear => gear === root ||
      (gear.location.kind === 'installed' && gear.location.suitId === root.id))
    const owned = inventory.equipment?.instances ?? []
    const recovered = selected.map(gear => gear === root ? { ...gear, location: { kind: 'inventory' as const } } : gear)
    inventory = { ...inventory, equipment: equipmentState([...owned, ...recovered], inventory.equipment) }
    const ids = new Set(selected.map(gear => gear.id))
    equipment = equipment.filter(gear => !ids.has(gear.id))
  }
  const remaining = exactLoot(items, equipment)
  const next = resourceInventoryUsage(inventory, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  const movedGrams = loot.grams - remaining.grams
  if (movedGrams <= 0 || next.grams - previous.grams !== movedGrams) throw Error('Loot conservation failed')
  return { inventory, remaining, movedGrams }
}

function verifyRequest(context: GameplayContext, request: InspectRequest) {
  requireLifecycleIds(context.accountId, context.actorId, context.sessionId, context.operationId,
    context.regionId, request.lootId, request.runId)
  verifyShipTick(context.tick)
  if (!nonnegative(request.presenceRevision)) throw Error('Invalid presence revision')
}

function verifyPick(item: Pick) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('Invalid loot selection')
  const keys = Object.keys(item).sort().join(',')
  if ('instanceId' in item && keys === 'instanceId') return requireLifecycleIds(item.instanceId)
  if ('definitionId' in item && keys === 'count,definitionId' && Number.isSafeInteger(item.count) && item.count > 0) {
    countItemDefinition(WHOLE_ITEM_CATALOG, item.definitionId)
    return
  }
  throw Error('Invalid loot selection')
}

export function openLootRecovery(db: Db, ports: LootRecoveryPorts, clock: Clock = utcClock) {
  const lootRecords = db.collection<LootOutcome>('character_loot_outcomes')

  async function reachable(context: GameplayContext, request: InspectRequest, run: Run, session: ClientSession,
    mode: 'inspect' | 'take') {
    if (run.status !== 'alive' || run.frame.regionId !== context.regionId) throw Error('Loot actor unavailable')
    const row = await lootRecords.findOne({ _id: request.lootId, version: 1 }, { session })
    if (!row || (row.recovery && row.recovery.status !== 'public') || row.frame.regionId !== context.regionId) throw Error('Public loot unavailable')
    assertLifecycleFrame(row.frame)
    const resolved = await ports.resolveReach(run, row, context, session, mode)
    if (!resolved || resolved.tick.tick !== context.tick.tick || resolved.tick.fence !== context.tick.fence) {
      throw Error('No current physical access to loot')
    }
    assertLifecycleFrame(resolved.frame)
    if (resolved.frame.kind !== row.frame.kind || resolved.frame.supportId !== row.frame.supportId ||
        resolved.frame.regionId !== row.frame.regionId) throw Error('Loot support changed')
    const actor = resolved.actor ?? run.frame
    if (row.frame.kind === 'wreck-local' && (actor.kind !== 'wreck-local' || actor.supportId !== row.frame.supportId)) {
      throw Error('Recipient must be aboard the wreck')
    }
    const source = row.recovery?.remaining ?? row
    const available = exactLoot(source.items, source.equipment)
    if (source.grams !== available.grams || !available.grams ||
        (row.recovery && (!nonnegative(row.recovery.revision) || row.recovery.revision < 1 ||
          !ports.retention && !!row.recovery.valuation))) throw Error('Invalid public loot record')
    if (ports.retention) checkPolicyVersion(ports.retention, row.recovery?.valuation)
    return { row, available, frame: resolved.frame, actor, revision: row.recovery?.revision ?? 0 }
  }

  return {
    inspect(context: GameplayContext, request: InspectRequest) {
      const admitted = structuredClone(context)
      const wanted = structuredClone(request)
      verifyRequest(admitted, wanted)
      return db.client.withSession(session => session.withTransaction(async () => {
        const now = clock.now()
        const account = await db.collection<Parameters<typeof accountEligibility>[0] & { _id: string }>('accounts')
          .findOne({ _id: admitted.accountId, status: 'active' }, { session })
        const gameplaySession = await db.collection<{ _id: string; accountId: string; expiresAt: Date; revokedAt?: Date | null }>('sessions').findOne({
          _id: admitted.sessionId, accountId: admitted.accountId, revokedAt: null, expiresAt: { $gt: now },
        }, { session })
        const run = await db.collection<Run>('characters').findOne({
          _id: wanted.runId, version: 1, accountId: admitted.accountId, actorId: admitted.actorId,
        }, { session })
        const presence = await db.collection<Presence>('presence_records').findOne({
          _id: wanted.runId, version: 1, regionId: admitted.regionId, state: 'online',
          sessionId: admitted.sessionId, revision: wanted.presenceRevision, grace: { $exists: false },
        }, { session })
        if (!account || !accountEligibility(account, now).gameplayAccess || !gameplaySession || !run || !presence) {
          throw Error('Loot inspection not authorized')
        }
        const { row, available, frame, revision } = await reachable(admitted, wanted, run, session, 'inspect')
        const valuation = ports.retention?.evaluate(lootSubjects(available), row.tick.tick)
        return { lootId: wanted.lootId, ...available, frame, revision, ...(valuation && { valuation }) }
      }, shipTransaction))
    },

    take(context: GameplayContext, request: TakeRequest) {
      const admitted = structuredClone(context)
      const wanted = structuredClone(request)
      verifyRequest(admitted, wanted)
      verifyPick(wanted.item)
      if (!nonnegative(wanted.lootRevision) || !nonnegative(wanted.carriedRevision)) throw Error('Invalid loot revision')
      return gameplayRuns(db, ports, admitted, clock).execute(gameplayCommand(admitted, { ...wanted, kind: 'loot-take' }),
        async records => {
          const run = await ownedRun(records, wanted.runId)
          if (run.carried.revision !== wanted.carriedRevision) throw Error('Recipient custody changed')
          await openPresence(db).requireOnline(run, records.session, admitted.sessionId, wanted.presenceRevision)
          const cache = await reachable(admitted, wanted, run, records.session, 'take')
          await records.verifyFrame(cache.actor)
          if (cache.revision !== wanted.lootRevision || !nonnegative(cache.revision + 1)) throw Error('Loot revision changed')
          const { inventory, remaining, movedGrams } = select(run.carried.inventory, cache.available, wanted.item)
          // Things in a wreck share the grade and age of the whole wreck.
          const valuation = cache.row.frame.kind === 'wreck-local' ? undefined : ports.retention?.evaluate(lootSubjects(remaining), cache.row.tick.tick)
          const recovery = { revision: cache.revision + 1, remaining, status: remaining.grams ? 'public' : 'empty',
            ...(valuation && { valuation }) } as const
          const changed = await lootRecords.updateOne({ _id: cache.row._id, version: 1, ...(cache.row.recovery ?
            { 'recovery.revision': cache.revision, 'recovery.status': 'public' } : { recovery: { $exists: false } }) },
          { $set: { recovery } }, { session: records.session })
          if (changed.modifiedCount !== 1) throw Error('Loot custody changed')
          const next = await records.replaceCarried(run, inventory, cache.actor)
          return { lootId: cache.row._id, lootRevision: recovery.revision, carriedRevision: next.carried.revision,
            retired: recovery.status === 'empty', movedGrams }
        })
    },
  }
}
