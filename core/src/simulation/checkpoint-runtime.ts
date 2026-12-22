import type { ClientSession, Db } from 'mongodb'
import type { WorldPublicationReference } from '../world/catalog'
import {
  checkpointIntervalTicks, checkpointStaleAfterMs, physicalCheckpointStore, type PhysicalChunk,
} from './checkpoints'
import { criticalOperations, type CriticalIdentity, type CriticalOutcome } from './critical-operations'
import type { Epoch, RegionDomain, SimulationTick } from './scheduler'

type OwnerTransaction = <T>(fence: number, action: (session: ClientSession) => Promise<T>) => Promise<T>

interface RecoveryCheckpoint {
  readonly digest: string
  readonly watermark: string
  readonly publication: WorldPublicationReference
}

export interface CheckpointedRegion<State, Command, Effect> {
  readonly id: string
  readonly domain: Pick<RegionDomain<State, Command, Effect, never>, 'step'>
  readonly checkpoint: {
    /** Explicitly provisioned only for a new region. Invalid/missing history never loads it. */
    readonly initialState?: State
    capture(state: Readonly<State>, context: SimulationTick): readonly PhysicalChunk[]
    restore(chunks: readonly PhysicalChunk[], context: SimulationTick): State
    clearTransient(state: State): State
    /** Apply a durable recovery record as an overlay, without re-executing the command. */
    apply(state: State, recovery: string, causal: SimulationTick): State
    /** Validate canonical revisions, custody, terminal facts and physical invariants. */
    validate(state: Readonly<State>, context: SimulationTick, session: ClientSession): Promise<void>
    /** Reconstruct an open-closed interval privately using verified domain evidence. This callback
     * reads durable evidence under the recovery fence and does not commit new durable outcomes.
     */
    advance?(state: State, from: SimulationTick, through: SimulationTick, session: ClientSession,
      checkpoint: RecoveryCheckpoint): Promise<State>
  }
  identity(effect: Effect): CriticalIdentity
  /** A rejected operation must leave all canonical gameplay state untouched. */
  commit(context: SimulationTick, effect: Effect, session: ClientSession): Promise<CriticalOutcome>
  publish(context: SimulationTick, state: Readonly<State>, session: ClientSession): Promise<void>
}

export function checkpointRuntime(db: Db, publication: WorldPublicationReference, origin: Epoch,
  transact: OwnerTransaction, ioTimeoutMs: number, now: () => bigint, maxRecoveryTicks?: number,
  assertClockHealthy?: () => void) {
  const store = physicalCheckpointStore(db, publication, origin, transact, ioTimeoutMs)
  const operations = criticalOperations(db)

  async function recover<State, Command, Effect>(region: CheckpointedRegion<State, Command, Effect>,
    activation: SimulationTick, context: (tick: bigint) => SimulationTick) {
    const { checkpoint } = region
    const began = now()
    const { fence, regionId } = activation
    const hasHead = await transact(fence, session => store.hasHead(regionId, session))
    if (!hasHead && checkpoint.initialState !== undefined) {
      const state = checkpoint.clearTransient(structuredClone(checkpoint.initialState))
      const candidate = await store.stage(activation, '0', checkpoint.capture(state, activation))
      await store.publish(candidate, async session => {
        assertClockHealthy?.()
        await operations.initialize(regionId, session)
        await checkpoint.validate(state, activation, session)
      })
      return { state, watermark: '0', began, restoredTick: activation.tick, reconciliationMs: 0 }
    }

    let rejected: unknown
    for await (const retained of store.retained(regionId, fence)) {
      const physical = { ...context(BigInt(retained.manifest.tick)), fence: retained.manifest.fence }
      if (BigInt(physical.tick) > BigInt(activation.tick)) {
        throw Error('Physical checkpoint is ahead of the activation tick')
      }
      let reconciled: { state: State; watermark: string }
      try {
        if (maxRecoveryTicks !== undefined && BigInt(activation.tick) - BigInt(physical.tick) > BigInt(maxRecoveryTicks)) {
          throw Error('Offline advancement exceeds the configured recovery bound')
        }
        const decoded = checkpoint.clearTransient(checkpoint.restore(retained.state, physical))
        reconciled = await transact(fence, async session => {
          assertClockHealthy?.()
          let previous = physical
          const evidence = { digest: retained.manifest._id, watermark: retained.manifest.watermark,
            publication: retained.manifest.publication }
          async function advance(state: State, through: SimulationTick) {
            if (previous.tick === through.tick) return state
            if (!checkpoint.advance) throw Error('Validated offline advancement is required')
            const advanced = await checkpoint.advance(state, previous, through, session, evidence)
            previous = through
            return advanced
          }
          const recovered = await operations.reconcile(regionId, retained.manifest.watermark, physical.tick,
            activation.tick, decoded, session, async (current, payload, tick) => {
              const causal = context(BigInt(tick))
              return checkpoint.apply(await advance(current, causal), payload, causal)
            })
          recovered.state = await advance(recovered.state, activation)
          await checkpoint.validate(recovered.state, activation, session)
          return recovered
        })
      } catch (error) {
        rejected ??= error
        continue
      }
      const candidate = await store.stage(activation, reconciled.watermark, checkpoint.capture(reconciled.state, activation))
      await store.publish(candidate, async () => assertClockHealthy?.())
      return { ...reconciled, began, restoredTick: physical.tick, reconciliationMs: elapsedMs(began) }
    }
    throw Error('No verified physical checkpoint is recoverable', { cause: rejected })
  }

  const elapsedMs = (before: bigint) => Number(now() - before) / 1_000_000

  return {
    async open<State, Command, Effect>(definition: CheckpointedRegion<State, Command, Effect>,
      activation: SimulationTick, context: (tick: bigint) => SimulationTick) {
      const recovered = await recover(definition, activation, context)
      let watermark = recovered.watermark
      let verified = recovered.began
      let attemptedTick = BigInt(activation.tick)
      let pending: Promise<void> | undefined
      let failedAttempts = 0
      let blockedAdmissions = 0
      let writeMs = 0
      // Preserve dispatch order even when the Mongo driver retries a transaction.
      let settlement: Promise<unknown> = Promise.resolve()

      async function checkpoint(tick: SimulationTick, state: Readonly<State>, final = false) {
        const began = now()
        const chunks = definition.checkpoint.capture(state, tick)
        definition.checkpoint.restore(chunks, tick)
        const candidate = await store.stage(tick, watermark, chunks)
        await store.publish(candidate, async session => {
          assertClockHealthy?.()
          if (final) await definition.checkpoint.validate(state, tick, session)
        })
        verified = began
        writeMs = elapsedMs(began)
      }

      return {
        state: recovered.state,
        commit(tick: SimulationTick, effect: Effect) {
          const identity = definition.identity(effect)
          const operation = settlement.then(() => transact(tick.fence, async session => {
            assertClockHealthy?.()
            const result = await operations.settle(tick.regionId, tick.tick, identity, session,
              () => definition.commit(tick, effect, session))
            assertClockHealthy?.()
            return result
          }))
          settlement = operation
          return operation.then(result => ({ result, tick }))
        },
        apply(state: State, entry: Awaited<ReturnType<typeof operations.settle>>, tick: SimulationTick) {
          if (entry.kind !== 'committed' || entry.recovery === undefined) return state
          if (BigInt(entry.sequence) !== BigInt(watermark) + 1n) throw Error('Noncontiguous critical-operation settlement')
          const next = definition.checkpoint.apply(state, entry.recovery, tick)
          watermark = entry.sequence
          return next
        },
        fresh() {
          const age = elapsedMs(verified)
          return age >= 0 && age < checkpointStaleAfterMs
        },
        blockedAdmission() { blockedAdmissions++ },
        maybeCheckpoint(snapshot: (earliest: bigint) => { tick: SimulationTick; state: State } | null) {
          if (pending) return
          const current = snapshot(attemptedTick + checkpointIntervalTicks)
          if (!current) return
          attemptedTick = BigInt(current.tick.tick)
          pending = checkpoint(current.tick, current.state).catch(() => { failedAttempts++ })
            .finally(() => { pending = undefined })
        },
        async close(snapshot: () => { tick: SimulationTick; state: State } | null) {
          await pending
          const current = snapshot()
          if (!current) throw Error('Final physical checkpoint cannot be verified')
          const state = definition.checkpoint.clearTransient(current.state)
          await checkpoint(current.tick, state, true)
        },
        metrics() {
          return { checkpointAgeMs: elapsedMs(verified), checkpointWriteMs: writeMs, checkpointFailedAttempts: failedAttempts,
            blockedAdmissions, durableWatermark: watermark, restoredTick: recovered.restoredTick,
            reconciliationMs: recovered.reconciliationMs }
        },
      }
    },
  }
}
