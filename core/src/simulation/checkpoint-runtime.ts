import type { ClientSession, Db } from 'mongodb'
import { log } from '../log'
import type { WorldPublicationReference } from '../world/catalog'
import {
  checkpointIntervalTicks, checkpointStaleAfterMs, physicalCheckpointStore, type PhysicalChunk,
} from './checkpoints'
import { criticalOperations, OperationRejected, type CriticalIdentity, type CriticalOutcome, type CriticalResult, type OutcomeElsewhere } from './critical-operations'
import { verifyEffectEntities, type Epoch, type RegionDomain, type SimulationTick } from './scheduler'

/** How much history one checkpoint may clean up. It is far more than what the world adds until the next one. */
const compactedPerCheckpoint = 500
const collectedPerCheckpoint = 256

type OwnerTransaction = <T>(fence: number, action: (session: ClientSession) => Promise<T>) => Promise<T>

interface RecoveryCheckpoint {
  readonly digest: string
  readonly watermark: string
  readonly publication: WorldPublicationReference
}

/** Counters start again with each start of Core. */
export interface CheckpointMetrics {
  readonly checkpointAgeMs: number
  /** How long the last successful checkpoint took to write. */
  readonly checkpointWriteMs: number
  readonly checkpointFailedAttempts: number
  readonly blockedAdmissions: number
  readonly durableWatermark: string
  /** The checkpoint that Core opened the region from, and how long that took. */
  readonly restoredTick: string
  readonly reconciliationMs: number
}

interface RecoveryClock {
  readonly maxTicks: number
  readonly maxEffectsPerTick: number
  assertHealthy(): void
}

/** A second region that waits for the outcome of an effect, because it may change both. */
export interface JointOutcome {
  /** The outcome is durable. Without a result it changed nothing in the second region. */
  settled(elsewhere: CriticalResult | null): void
  failed(error: unknown): void
}

export interface CheckpointedRegion<State, Command, Effect> {
  readonly id: string
  /** The world of this region, if the universe has several. Its checkpoints name it. */
  readonly publication?: WorldPublicationReference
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
    /** Confirm ephemeris, collision and domain input coverage for an ordinary step without player commands. */
    verifyOfflineTick?(state: Readonly<State>, tick: SimulationTick, session: ClientSession,
      checkpoint: RecoveryCheckpoint): Promise<boolean>
  }
  identity(effect: Effect): CriticalIdentity
  /** A rejected operation must leave all canonical gameplay state untouched. Throw OperationRejected
   * to refuse after staging writes; the owner rolls them back.
   */
  commit(context: SimulationTick, effect: Effect, session: ClientSession): Promise<CriticalOutcome>
  /** The second region that an effect of this one may change. It is asked once, before the transaction. */
  joint?(effect: Effect): JointOutcome | undefined
  /** An effect that only holds this region still while another one decides. It is settled there and not here. */
  held?(context: SimulationTick, effect: Effect): Promise<CriticalResult | null> | undefined
  publish(context: SimulationTick, state: Readonly<State>, session: ClientSession): Promise<void>
  /** The outcome is durable and its recovery record has been applied to the live state. */
  settled?(effect: Effect, result: CriticalResult): void
  /** The staged snapshot committed under the current fence and may now reach transport. */
  published?(context: SimulationTick, state: Readonly<State>): void
}

export function checkpointRuntime(db: Db, universe: WorldPublicationReference | null, origin: Epoch,
  transact: OwnerTransaction, ioTimeoutMs: number, now: () => bigint, clock?: RecoveryClock) {
  const operations = criticalOperations(db)
  function storeOf(publication = universe) {
    if (!publication) throw Error('A region of several worlds has to name its own')
    return physicalCheckpointStore(db, publication, origin, transact, ioTimeoutMs)
  }
  type Store = ReturnType<typeof storeOf>

  async function recover<State, Command, Effect>(store: Store, region: CheckpointedRegion<State, Command, Effect>,
    activation: SimulationTick, context: (tick: bigint) => SimulationTick) {
    const { checkpoint } = region
    const began = now()
    const { fence, regionId } = activation
    const hasHead = await transact(fence, session => store.hasHead(regionId, session))
    if (!hasHead && checkpoint.initialState !== undefined) {
      const state = checkpoint.clearTransient(structuredClone(checkpoint.initialState))
      const candidate = await store.stage(activation, '0', checkpoint.capture(state, activation))
      await store.publish(candidate, async session => {
        clock?.assertHealthy()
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
      let reconstructed = false
      try {
        if (clock && BigInt(activation.tick) - BigInt(physical.tick) > BigInt(clock.maxTicks)) {
          throw Object.assign(Error('Offline advancement exceeds the configured recovery bound'), { code: 'RECOVERY_BOUND' })
        }
        const reconciled = await store.recover(activation, async session => {
          reconstructed = false
          clock?.assertHealthy()
          const decoded = checkpoint.clearTransient(checkpoint.restore(retained.state, physical))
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
          if (checkpoint.verifyOfflineTick && previous.tick !== activation.tick) {
            if (!clock) throw Error('Offline settlement requires a qualified clock')
            for (let next = BigInt(previous.tick) + 1n; next <= BigInt(activation.tick); next++) {
              clock.assertHealthy()
              const tick = context(next)
              if (!await checkpoint.verifyOfflineTick(recovered.state, tick, session, evidence)) {
                throw Error('Offline simulation coverage is unavailable')
              }
              const pending = new Set<string>()
              const stepped = region.domain.step(recovered.state, tick, [], pending)
              if (!stepped) throw Error('Offline simulation could not advance safely')
              if (!Array.isArray(stepped.effects) || stepped.effects.length > clock.maxEffectsPerTick) {
                throw Error('Offline settlement exceeds the configured effect bound')
              }
              verifyEffectEntities(stepped.effects, pending)
              recovered.state = stepped.state
              for (const effect of stepped.effects) {
                const settled = await operations.settle(regionId, tick.tick, region.identity(effect.payload), session,
                  () => region.commit(tick, effect.payload, session))
                if (settled.kind !== 'committed' || settled.recovery === undefined ||
                    BigInt(settled.sequence) !== BigInt(recovered.watermark) + 1n) {
                  throw Error('Offline settlement did not commit a new causal outcome')
                }
                recovered.state = checkpoint.apply(recovered.state, settled.recovery, tick)
                recovered.watermark = settled.sequence
              }
            }
          } else {
            recovered.state = await advance(recovered.state, activation)
          }
          await checkpoint.validate(recovered.state, activation, session)
          const chunks = checkpoint.capture(recovered.state, activation)
          checkpoint.restore(chunks, activation)
          reconstructed = true
          return { result: recovered, chunks }
        }, () => clock?.assertHealthy())
        return { ...reconciled, began, restoredTick: physical.tick, reconciliationMs: elapsedMs(began) }
      } catch (error) {
        if (reconstructed) throw error
        log('warn', 'core.checkpoint_rejected', { regionId, tick: physical.tick, fence: physical.fence, activationTick: activation.tick }, error)
        rejected ??= error
      }
    }
    throw Error('No verified physical checkpoint is recoverable', { cause: rejected })
  }

  const elapsedMs = (before: bigint) => Number(now() - before) / 1_000_000

  return {
    async open<State, Command, Effect>(definition: CheckpointedRegion<State, Command, Effect>,
      activation: SimulationTick, context: (tick: bigint) => SimulationTick) {
      const store = storeOf(definition.publication)
      const recovered = await recover(store, definition, activation, context)
      log('info', 'core.region_recovered', { regionId: activation.regionId, fence: activation.fence, tick: activation.tick,
        restoredTick: recovered.restoredTick, reconciliationMs: Math.round(recovered.reconciliationMs) })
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
          clock?.assertHealthy()
          if (final) await definition.checkpoint.validate(state, tick, session)
        })
        verified = began
        writeMs = elapsedMs(began)
      }

      let maintenance: Promise<void> | undefined
      let collectedThrough: string | null = null
      /** Remove history that no recovery needs any more. A failure only leaves it for the next checkpoint. */
      async function maintain({ regionId, fence, tick }: SimulationTick) {
        try {
          await transact(fence, async session => {
            const covered = await store.coveredWatermark(regionId, fence, session)
            if (covered !== null) await operations.compact(regionId, covered, compactedPerCheckpoint, session)
          })
          collectedThrough = (await transact(fence, session => store.collect(regionId, collectedThrough, collectedPerCheckpoint, session))).next
        } catch (error) { log('warn', 'core.history_maintenance_failed', { regionId, tick, fence }, error) }
      }

      return {
        state: recovered.state,
        commit(tick: SimulationTick, effect: Effect): Promise<{ readonly result: CriticalResult; readonly tick: SimulationTick }> {
          const waiting = definition.held?.(tick, effect)
          if (waiting) {
            const operation = settlement.then(() => waiting)
            settlement = operation
            return operation.then(result => ({ result: result ?? { kind: 'rejected', receipt: '' }, tick }))
          }
          const identity = definition.identity(effect), joint = definition.joint?.(effect)
          const settle = (execute: (session: ClientSession) => Promise<CriticalOutcome>) =>
            transact(tick.fence, async session => {
              clock?.assertHealthy()
              let also: OutcomeElsewhere | undefined
              const result = await operations.settle(tick.regionId, tick.tick, identity, session, async () => {
                const outcome = await execute(session)
                also = outcome.kind === 'committed' ? outcome.elsewhere : undefined
                return outcome
              })
              const elsewhere = also ? await settleElsewhere(also, session) : null
              clock?.assertHealthy()
              return { result, elsewhere }
            })
          async function settleElsewhere({ regionId, tick, identity, recovery }: OutcomeElsewhere, session: ClientSession) {
            if (!joint) throw Error('The other region does not wait for this outcome')
            const settled = await operations.settle(regionId, tick, identity, session, async () => ({ kind: 'committed', receipt: '', recovery }))
            if (settled.kind !== 'committed' || settled.recovery === undefined) throw Error('The other region already has another outcome')
            return settled
          }
          const operation = settlement.then(() => settle(session => definition.commit(tick, effect, session))
            .catch(error => {
              if (!(error instanceof OperationRejected)) throw error
              const { message } = error
              return settle(async () => ({ kind: 'rejected', receipt: message }))
            })).then(({ result, elsewhere }) => {
              joint?.settled(elsewhere)
              return result
            }).catch(error => {
              joint?.failed(error)
              throw error
            })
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
          pending = checkpoint(current.tick, current.state).then(() => {
            // The next checkpoint does not wait for it.
            maintenance ??= maintain(current.tick).finally(() => { maintenance = undefined })
          }).catch(error => {
            failedAttempts++
            // The world stops when no checkpoint succeeds for a while.
            log('warn', 'core.checkpoint_failed', { regionId: current.tick.regionId, tick: current.tick.tick, fence: current.tick.fence, failedAttempts,
              ageMs: Math.round(elapsedMs(verified)), staleAfterMs: checkpointStaleAfterMs }, error)
          }).finally(() => { pending = undefined })
        },
        async close(snapshot: () => { tick: SimulationTick; state: State } | null) {
          await pending
          await maintenance
          const current = snapshot()
          if (!current) throw Error('Final physical checkpoint cannot be verified')
          const state = definition.checkpoint.clearTransient(current.state)
          await checkpoint(current.tick, state, true)
        },
        metrics(): CheckpointMetrics {
          return { checkpointAgeMs: elapsedMs(verified), checkpointWriteMs: writeMs, checkpointFailedAttempts: failedAttempts,
            blockedAdmissions, durableWatermark: watermark, restoredTick: recovered.restoredTick,
            reconciliationMs: recovered.reconciliationMs }
        },
      }
    },
  }
}
