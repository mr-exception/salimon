import type { ClientSession, Db } from 'mongodb'
import { log } from '../log'
import type { LiveWorld } from '../online/observation'
import type { LiveTick } from '../ship/ship-custody'
import { openWorldCatalog, type WorldPublicationReference } from '../world/catalog'
import { worldEpochAfterTicks } from '../world/epoch'
import type { RegistryReference } from '../world/registry'
import { openChronyClock, type ChronyOptions } from './chrony-clock'
import { checkpointRuntime, type CheckpointMetrics, type CheckpointedRegion } from './checkpoint-runtime'
import { migrateCriticalOperations } from './critical-operations'
import { simulationOwnerFence } from './owner-fence'
import { qualifyRestartClock, type RestartClockPolicy, type UtcClockSample } from './restart-clock'
import { RegionScheduler, simulationId, type Epoch, type RegionDomain, type RegionLimits, type SimulationTick } from './scheduler'

export interface SimulationLimits extends RegionLimits {
  readonly pulseMs: number
  readonly leaseMs: number
  readonly heartbeatMs: number
  readonly ioTimeoutMs: number
  readonly clockGapMs: number
  readonly regions: number
}

export interface SimulationRegion<State, Command, Effect, Receipt> {
  readonly id: string
  readonly recoveredTick: string
  readonly state: State
  readonly domain: RegionDomain<State, Command, Effect, Receipt>
  /** Persist effects and stable idempotency receipts in this transaction. */
  commit(context: SimulationTick, effect: Effect, session: ClientSession): Promise<Receipt>
  /** Stage a versioned authoritative snapshot. Transport may consume it only after commit. */
  publish(context: SimulationTick, state: Readonly<State>, session: ClientSession): Promise<void>
}

/** What the owner runs: one world, or several that their registry names. Then each region names its own. */
export type Universe = WorldPublicationReference | RegistryReference

interface ClockAnchor {
  /** TT origin at simulation tick zero, identical on every owner. */
  readonly epoch: Epoch
  /** Shared tick established by the activation/recovery owner at monotonicNs. */
  readonly liveTick: string
  readonly monotonicNs: bigint
  /** Numerator of the fractional tick over one billion. */
  readonly fractionalTick?: bigint
}

/** The checkpoint numbers exist only where Core keeps checkpoints. */
export type RegionMetrics = ReturnType<RegionScheduler<unknown, unknown, unknown, unknown>['status']> & Partial<CheckpointMetrics>

export interface CoreSimulation {
  ready(): boolean
  start(): void
  close(): Promise<void>
  /** The state of each region for the log. */
  metrics?(): Readonly<Record<string, RegionMetrics>>
  /** The live world as last published, for readers that change nothing. Null while it is not ready. */
  observe?(): LiveWorld | null
  /** The regions in which new runs can begin. */
  readonly startingRegions?: readonly string[]
  /** How long new runs took lately, and how many found no place, since this Core started. */
  starts?(): { readonly begun: number; readonly withoutPlace: number; readonly recent: number; readonly p50Ms: number | null; readonly p95Ms: number | null; readonly p99Ms: number | null }
}

const nanosecondsPerMs = 1_000_000n
const tickFormat = /^(0|[1-9][0-9]{0,39})$/
const milliseconds = (ns: bigint) => Number(ns / nanosecondsPerMs)
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const validTick = (tick: string) => typeof tick === 'string' && tickFormat.test(tick)

function validateLimits(limits: SimulationLimits) {
  const values = [limits.pulseMs, limits.leaseMs, limits.heartbeatMs, limits.ioTimeoutMs, limits.clockGapMs,
    limits.regions, limits.catchUpSteps, limits.tickDebt, limits.queuedCommands, limits.pendingEffects, limits.snapshotEveryTicks]
  if (!values.every(positive) || limits.heartbeatMs + limits.ioTimeoutMs + limits.pulseMs >= limits.leaseMs ||
      limits.pulseMs > limits.clockGapMs || limits.catchUpSteps > limits.tickDebt ||
      values.some(n => n > 2_147_483_647)) throw Error('Invalid simulation limits')
}

/** Existing internal scheduler composition for already recovered, externally owned regions. */
export function openSimulation<State, Command, Effect, Receipt>(
  db: Db, universe: Universe, anchor: ClockAnchor, settings: SimulationLimits,
  regions: readonly SimulationRegion<State, Command, Effect, Receipt>[], now = process.hrtime.bigint,
) {
  return openRuntime(db, universe, anchor, settings, regions, now, false)
}

/** Production persistence composition. Activation requires a verified checkpoint
 * for every region before the global owner can admit commands or observation.
 */
export async function openCheckpointedSimulation<State, Command, Effect>(
  db: Db, universe: Universe, anchor: ClockAnchor, settings: SimulationLimits,
  regions: readonly CheckpointedRegion<State, Command, Effect>[], now = process.hrtime.bigint,
) {
  await migrateCriticalOperations(db)
  return openRuntime<State, Command, Effect, never>(db, universe, anchor, settings, regions, now, true)
}

export async function openClockedCheckpointedSimulation<State, Command, Effect>(
  db: Db, universe: Universe, epoch: Epoch, settings: SimulationLimits,
  regions: readonly CheckpointedRegion<State, Command, Effect>[],
  clock: { readonly readUtc: () => UtcClockSample; readonly policy: RestartClockPolicy }, now = process.hrtime.bigint,
) {
  await migrateCriticalOperations(db)
  const qualified = qualifyRestartClock(epoch, clock.readUtc, clock.policy, now)
  return openRuntime<State, Command, Effect, never>(db, universe, qualified.anchor, settings, regions, now, true,
    qualified.assertHealthy)
}

/** Use Chrony's local synchronization evidence for an explicitly composed region owner. */
export async function openChronyCheckpointedSimulation<State, Command, Effect>(
  db: Db, universe: Universe, epoch: Epoch, settings: SimulationLimits,
  regions: readonly CheckpointedRegion<State, Command, Effect>[], options: ChronyOptions, policy: RestartClockPolicy,
) {
  const clock = await openChronyClock(options)
  try {
    const runtime = await openClockedCheckpointedSimulation(db, universe, epoch, settings, regions,
      { readUtc: clock.readUtc, policy })
    return { ...runtime, async close() {
      try { await runtime.close() } finally { clock.close() }
    } }
  } catch (error) {
    clock.close()
    throw error
  }
}

async function openRuntime<State, Command, Effect, Receipt>(
  db: Db, universe: Universe, anchor: ClockAnchor, settings: SimulationLimits,
  regions: readonly (SimulationRegion<State, Command, Effect, Receipt> | CheckpointedRegion<State, Command, Effect>)[],
  now: () => bigint, checkpointed: boolean, assertClockHealthy?: () => void,
) {
  const limits = { ...settings }
  validateLimits(limits)
  const clockAnchor = structuredClone(anchor)
  const fractionalTick = clockAnchor.fractionalTick ?? 0n
  if (!validTick(clockAnchor.liveTick) || typeof clockAnchor.monotonicNs !== 'bigint' || clockAnchor.monotonicNs < 0n ||
      typeof fractionalTick !== 'bigint' || fractionalTick < 0n || fractionalTick >= 1_000_000_000n ||
      !regions.length || regions.length > limits.regions || new Set(regions.map(region => region.id)).size !== regions.length ||
      regions.some(region => !simulationId(region.id) || (!('checkpoint' in region) &&
        (!validTick(region.recoveredTick) || region.recoveredTick !== clockAnchor.liveTick)))) {
    throw Error('Simulation requires regions recovered at the verified shared activation tick')
  }
  const clockStart = BigInt(clockAnchor.liveTick)
  const alone = 'digest' in universe ? null : universe
  const source = alone && (await openWorldCatalog(alone)).requireSource(alone)
  const epochAt = (tick: bigint) => worldEpochAfterTicks(clockAnchor.epoch, tick.toString())
  source?.sample(epochAt(clockStart))
  const timeline = JSON.stringify([alone ? { revision: alone.revision, worldDigest: alone.worldDigest, motionDigest: alone.motionDigest }
    : universe, epochAt(0n)])
  const lease = simulationOwnerFence(db, timeline, limits.leaseMs, limits.ioTimeoutMs)
  const cursors = db.collection<{ _id: string; tick: string; fence: number }>('simulation_publication_heads')
  const leaseLength = BigInt(limits.leaseMs) * nanosecondsPerMs
  const heartbeat = BigInt(limits.heartbeatMs) * nanosecondsPerMs
  const clockGap = BigInt(limits.clockGapMs) * nanosecondsPerMs
  const began = now()
  if (began < clockAnchor.monotonicNs || began - clockAnchor.monotonicNs > clockGap) throw Error('Stale simulation clock anchor')
  const fence = await lease.acquire()
  let validUntil = began + leaseLength
  let renewAt = began + heartbeat
  let last = began
  let renewal: Promise<void> | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let closing: Promise<void> | undefined
  let failed = false
  let stopped = false
  let clockRejected = false
  const persistence = new Map<string, {
    fresh(): boolean
    blockedAdmission(): void
    pulse(): void
    close(): Promise<void>
    metrics(): CheckpointMetrics
  }>()
  const fresh = () => [...persistence.values()].every(region => region.fresh())
  function requireHealthyClock() {
    if (clockRejected) throw Error('Simulation clock is suspended')
    try { assertClockHealthy?.() } catch (error) {
      clockRejected = true
      log('error', 'core.clock_rejected', {}, error)
      throw error
    }
  }
  function clockHealthy() {
    try { requireHealthyClock(); return true } catch { return false }
  }
  const live = () => {
    const instant = now()
    return !failed && !stopped && instant >= last && instant < validUntil && instant - last <= clockGap && fresh() && clockHealthy()
  }
  const schedulers = new Map<string, RegionScheduler<State, Command, Effect, (state: State) => State>>()
  const checkpoints = checkpointRuntime(db, alone, epochAt(0n), lease.transact, limits.ioTimeoutMs, now,
    assertClockHealthy ? { maxTicks: limits.tickDebt, maxEffectsPerTick: limits.pendingEffects, assertHealthy: requireHealthyClock } : undefined)

  try {
    if (!checkpointed) {
      await lease.transact(fence, async session => {
        for (const region of regions) {
          const previous = await cursors.findOne({ _id: region.id }, { session })
          if (previous && (!validTick(previous.tick) || BigInt(previous.tick) > clockStart)) {
            throw Error('Simulation recovery predates published authority')
          }
        }
      })
    }
    for (const region of regions) {
      const context = (tick: bigint) => ({ regionId: region.id, fence, tick: tick.toString(), epoch: epochAt(tick) })
      const publish = (tick: SimulationTick, snapshot: Readonly<State>) => lease.transact(fence, async session => {
        requireHealthyClock()
        const previous = await cursors.findOne({ _id: region.id }, { session })
        if (previous && BigInt(previous.tick) >= BigInt(tick.tick)) throw Error('Nonmonotone simulation publication')
        await region.publish(tick, snapshot, session)
        await cursors.updateOne({ _id: region.id }, { $set: { fence, tick: tick.tick } }, { upsert: true, session })
      }).then(() => { if ('checkpoint' in region) region.published?.(tick, snapshot) })
      const owner = 'checkpoint' in region ? await checkpoints.open(region, context(clockStart), context) : undefined
      const state = 'checkpoint' in region ? owner!.state : structuredClone(region.state)
      const scheduler = new RegionScheduler<State, Command, Effect, (state: State) => State>(
        clockStart, state, {
          step: (state, tick, commands, blocked) => region.domain.step(state, tick, commands, blocked),
          reconcile: (state, apply) => apply(state),
        }, limits, context, live, async (tick, effect) => {
          if ('checkpoint' in region) {
            const entry = await owner!.commit(tick, effect)
            return state => {
              const next = owner!.apply(state, entry.result, entry.tick)
              region.settled?.(effect, entry.result)
              return next
            }
          }
          const receipt = await lease.transact(fence, session => region.commit(tick, effect, session))
          return state => region.domain.reconcile(state, receipt)
        }, publish)
      if (owner) {
        persistence.set(region.id, {
          fresh: owner.fresh,
          blockedAdmission: owner.blockedAdmission,
          pulse: () => owner.maybeCheckpoint(earliest => scheduler.settledSnapshot(earliest)),
          close: () => owner.close(() => scheduler.settledSnapshot()),
          metrics: owner.metrics,
        })
      }
      schedulers.set(region.id, scheduler)
    }
    if (checkpointed) {
      await lease.transact(fence, async session => {
        requireHealthyClock()
        for (const region of regions) {
          await cursors.updateOne({ _id: region.id }, { $set: { fence, tick: clockAnchor.liveTick } }, { upsert: true, session })
        }
        requireHealthyClock()
      })
    }
  } catch (error) {
    await lease.release(fence).catch(() => undefined)
    throw error
  }

  function suspend(reason: 'clock' | 'ownership' | 'checkpoint', details: Readonly<Record<string, unknown>>, error?: unknown) {
    const first = !failed && !stopped
    failed = true
    if (timer) clearInterval(timer)
    for (const scheduler of schedulers.values()) scheduler.stop(reason)
    if (first) log('error', 'core.simulation_suspended', { reason, fence, ...details, regions: metrics() }, error)
  }

  function advance() {
    if (failed || stopped) return
    const instant = now()
    if (instant < last || instant - last > clockGap) {
      // The process was blocked or paused for this long.
      suspend('clock', { cause: 'gap', gapMs: milliseconds(instant - last), allowedMs: limits.clockGapMs })
      return
    }
    if (!clockHealthy()) { suspend('clock', { cause: 'rejected' }); return }
    if (instant >= validUntil) { suspend('ownership', { cause: 'lease_expired', overdueMs: milliseconds(instant - validUntil) }); return }
    if (!fresh()) { suspend('checkpoint', { cause: 'stale' }); return }
    last = instant
    if (instant >= renewAt && !renewal) {
      renewal = lease.renew(fence).then(renewed => {
        if (!renewed || now() >= validUntil) { suspend('ownership', { cause: renewed ? 'renewed_too_late' : 'lease_lost' }); return }
        // Start measuring the local validity window before sending the
        // renewal, so driver latency can only shorten it.
        validUntil = instant + leaseLength
        renewAt = instant + heartbeat
      }).catch(error => suspend('ownership', { cause: 'renewal_failed' }, error)).finally(() => { renewal = undefined })
    }
    const due = clockStart + ((instant - clockAnchor.monotonicNs) * 60n + fractionalTick) / 1_000_000_000n
    try { const epoch = epochAt(due); source?.sample(epoch) } catch (error) { suspend('clock', { cause: 'epoch' }, error); return }
    for (const scheduler of schedulers.values()) scheduler.pulse(due)
    for (const region of persistence.values()) region.pulse()
  }

  const metrics = () => Object.fromEntries([...schedulers].map(([id, scheduler]) => [id, {
    ...scheduler.status(), ...persistence.get(id)?.metrics(),
  }]))
  function isCurrentTick(regionId: string, tick: LiveTick) {
    const status = schedulers.get(regionId)?.status()
    return status?.ready === true && status.fence === tick.fence && status.tick === tick.tick
  }
  return {
    advance,
    /** Join a lifecycle write started by a trusted server service. */
    async lockCurrentTick(regionId: string, supplied: LiveTick, session: ClientSession) {
      const tick = { ...supplied }
      return isCurrentTick(regionId, tick) && await lease.lock(fence, session) && isCurrentTick(regionId, tick)
    },
    admit(region: string, command: Command, entities: readonly string[]) {
      const scheduler = schedulers.get(region)
      if (!scheduler) throw Error('Unknown simulation region')
      try { return scheduler.admit(command, entities) } catch (error) {
        persistence.get(region)?.blockedAdmission()
        throw error
      }
    },
    async observe<T>(regionId: string, tick: LiveTick, publication: WorldPublicationReference,
      read: (epoch: Epoch, session: ClientSession) => Promise<T>) {
      const region = regions.find(({ id }) => id === regionId)
      const own = region && 'publication' in region ? region.publication : alone
      if (!own || own.revision !== publication?.revision || own.worldDigest !== publication.worldDigest || own.motionDigest !== publication.motionDigest) {
        throw Error('Canonical world publication mismatch')
      }
      const admitted = { ...tick }
      const requireCurrent = () => {
        if (!isCurrentTick(regionId, admitted)) throw Error('Stale world observation tick')
      }
      requireCurrent()
      const epoch = epochAt(BigInt(admitted.tick))
      const result = await lease.transact(fence, async session => {
        requireCurrent()
        const result = await read({ ...epoch }, session)
        requireCurrent()
        return result
      })
      requireCurrent()
      return result
    },
    metrics,
    ready: () => live() && Object.values(metrics()).every(region => region.ready),
    start() {
      if (failed || stopped || timer) throw Error('Simulation runtime cannot start')
      advance()
      if (!failed) timer = setInterval(advance, limits.pulseMs)
    },
    close() {
      return closing ??= (async () => {
        stopped = true
        if (timer) clearInterval(timer)
        for (const scheduler of schedulers.values()) scheduler.stop('shutdown')
        try {
          await Promise.all([renewal, ...[...schedulers.values()].map(scheduler => scheduler.drain())])
          if (!failed) {
            for (const region of persistence.values()) await region.close()
          }
        } finally {
          // A suspended world may have lost its database. Its lease then expires by itself.
          await lease.release(fence).catch(error => { if (!failed) throw error })
        }
      })()
    },
  }
}
