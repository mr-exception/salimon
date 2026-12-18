import { randomUUID } from 'node:crypto'
import { PRIMARY_ITEM_CATALOG, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { resolvePossessions, type PrimaryItemCatalog } from '../crafting/primaryItems'
import type { Valuation } from '../loot/valuation'
import type { LiveTick } from '../ship/ship-custody'
import type { Records, Run } from './presence'
import { requireLifecycleIds, type DeathCause, type LifecycleFrame } from './run-persistence'

export type Loot = NonNullable<ReturnType<typeof resolvePossessions>['loot']>
export interface LootAnchor {
  readonly frame: LifecycleFrame
  readonly proofId: string
}

type LootEvent =
  | { readonly reason: 'unsafe-logout' | 'stasis-transfer' }
  | { readonly reason: 'death'; readonly cause: DeathCause; readonly podId?: string }

export interface LootOutcome extends Loot, LootAnchor {
  readonly _id: string
  readonly version: 1
  readonly runId?: string
  readonly reason: LootEvent['reason'] | 'wreck-storage'
  readonly wreckId?: string
  readonly sourceStoreId?: string
  readonly departureFrame?: LifecycleFrame
  readonly cause?: DeathCause
  readonly podId?: string
  readonly operationId: string
  readonly tick: LiveTick
  readonly recovery?: {
    readonly revision: number
    readonly remaining: Loot
    readonly status: 'public' | 'empty' | 'expired'
    readonly valuation?: Valuation
    readonly expiry?: { readonly tick: LiveTick; readonly operationId: string; readonly contents: Loot }
  }
}

/** Only an authoritative lifecycle transaction may debit its run and credit this cache. */
export async function stageLoot(records: Records, run: Run, event: LootEvent,
  validateAnchor: (loot: Loot) => Promise<LootAnchor | null>, primary: PrimaryItemCatalog = PRIMARY_ITEM_CATALOG) {
  const settlement = event.reason === 'stasis-transfer' ? 'transfer' : event.reason
  const { retained, loot } = resolvePossessions(run._id, { inventory: run.carried.inventory, primary: run.primaryItems ?? [] },
    settlement, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG, primary)
  if (!loot || (!Object.keys(loot.items).length && !loot.equipment.length)) return { inventory: retained.inventory }
  const validated = await validateAnchor(loot)
  if (!validated) throw Error('Recoverable loot outcome unavailable')
  const { frame, proofId } = validated
  requireLifecycleIds(proofId)
  await records.verifyFrame(frame, true)
  // Older terminal pod outcomes use the run ID; one surviving run can leave multiple caches.
  const lootId = event.reason === 'death' ? run._id : randomUUID()
  await records.db.collection<LootOutcome>('character_loot_outcomes').insertOne({
    _id: lootId, version: 1, runId: run._id, operationId: records.command.operationId,
    tick: records.command.tick, frame, proofId, ...event, ...loot,
  }, { session: records.session })
  return { inventory: retained.inventory, lootId }
}
