import type { ClientSession, Db } from 'mongodb'
import type { LiveTick } from '../ship/ship-custody'
import { openWorldCatalog, type WorldPublicationReference } from '../world/catalog'
import { worldEpochAfterTicks } from '../world/epoch'
import { simulationOwnerFence } from './owner-fence'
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

interface ClockAnchor {
  /** TT origin at simulation tick zero, identical on every owner. */
  readonly epoch: Epoch
  /** Shared tick established by the activation/recovery owner at monotonicNs. */
  readonly liveTick: string
  readonly monotonicNs: bigint
}

export interface CoreSimulation {
  ready(): boolean
  start(): void
  close(): Promise<void>
}

const nanosecondsPerMs = 1_000_000n
const tickFormat = /^(0|[1-9][0-9]{0,39})$/
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const validTick = (tick: string) => typeof tick === 'string' && tickFormat.test(tick)

function validateLimits(limits: SimulationLimits) {
  const values = [limits.pulseMs, limits.leaseMs, limits.heartbeatMs, limits.ioTimeoutMs, limits.clockGapMs,
    limits.regions, limits.catchUpSteps, limits.tickDebt, limits.queuedCommands, limits.pendingEffects, limits.snapshotEveryTicks]
  if (!values.every(positive) || limits.heartbeatMs + limits.ioTimeoutMs + limits.pulseMs >= limits.leaseMs ||
      limits.pulseMs > limits.clockGapMs || limits.catchUpSteps > limits.tickDebt ||
      values.some(n => n > 2_147_483_647)) throw Error('Invalid simulation limits')
}

/** Production Core composition for internal simulation owners. No gameplay or
 * checkpoint policy is inferred from host time or a missing recovery record.
 */
export async function openSimulation<State, Command, Effect, Receipt>(
  db: Db, publication: WorldPublicationReference, anchor: ClockAnchor, settings: SimulationLimits,
  regions: readonly SimulationRegion<State, Command, Effect, Receipt>[], now = process.hrtime.bigint,
) {
  const limits = { ...settings }
  validateLimits(limits)
  const clockAnchor = structuredClone(anchor)
  if (!validTick(clockAnchor.liveTick) || typeof clockAnchor.monotonicNs !== 'bigint' || clockAnchor.monotonicNs < 0n ||
      !regions.length || regions.length > limits.regions || new Set(regions.map(region => region.id)).size !== regions.length ||
      regions.some(region => !simulationId(region.id) || !validTick(region.recoveredTick) ||
        BigInt(region.recoveredTick) !== BigInt(clockAnchor.liveTick))) {
    throw Error('Simulation requires regions recovered at the verified shared activation tick')
  }
  const clockStart = BigInt(clockAnchor.liveTick)
  const catalog = await openWorldCatalog()
  const source = catalog.requireSource(publication)
  const epochAt = (tick: bigint) => worldEpochAfterTicks(clockAnchor.epoch, tick.toString())
  source.sample(epochAt(clockStart))
  const timeline = JSON.stringify([catalog.publication(), epochAt(0n)])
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
  const live = () => {
    const instant = now()
    return !failed && !stopped && instant >= last && instant < validUntil && instant - last <= clockGap
  }
  const schedulers = new Map<string, RegionScheduler<State, Command, Effect, Receipt>>()

  try {
    await lease.transact(fence, async session => {
      for (const region of regions) {
        const previous = await cursors.findOne({ _id: region.id }, { session })
        if (previous && (!validTick(previous.tick) || BigInt(previous.tick) > clockStart)) {
          throw Error('Simulation recovery predates published authority')
        }
      }
    })
    for (const region of regions) {
      const context = (tick: bigint) => ({ regionId: region.id, fence, tick: tick.toString(), epoch: epochAt(tick) })
      const scheduler = new RegionScheduler(clockStart, structuredClone(region.state), region.domain, limits, context, live,
        (tick, effect) => lease.transact(fence, session => region.commit(tick, effect, session)),
        (tick, snapshot) => lease.transact(fence, async session => {
          const previous = await cursors.findOne({ _id: region.id }, { session })
          if (previous && BigInt(previous.tick) >= BigInt(tick.tick)) throw Error('Nonmonotone simulation publication')
          await region.publish(tick, snapshot, session)
          await cursors.updateOne({ _id: region.id }, { $set: { fence, tick: tick.tick } }, { upsert: true, session })
        }))
      schedulers.set(region.id, scheduler)
    }
  } catch (error) {
    await lease.release(fence).catch(() => undefined)
    throw error
  }

  function suspend(reason: 'clock' | 'ownership') {
    failed = true
    if (timer) clearInterval(timer)
    for (const scheduler of schedulers.values()) scheduler.stop(reason)
  }

  function advance() {
    if (failed || stopped) return
    const instant = now()
    if (instant < last || instant - last > clockGap) { suspend('clock'); return }
    if (instant >= validUntil) { suspend('ownership'); return }
    last = instant
    if (instant >= renewAt && !renewal) {
      renewal = lease.renew(fence).then(renewed => {
        if (!renewed || now() >= validUntil) { suspend('ownership'); return }
        // Start measuring the local validity window before sending the
        // renewal, so driver latency can only shorten it.
        validUntil = instant + leaseLength
        renewAt = instant + heartbeat
      }).catch(() => suspend('ownership')).finally(() => { renewal = undefined })
    }
    const due = clockStart + (instant - clockAnchor.monotonicNs) * 60n / 1_000_000_000n
    try { source.sample(epochAt(due)) } catch { suspend('clock'); return }
    for (const scheduler of schedulers.values()) scheduler.pulse(due)
  }

  const metrics = () => Object.fromEntries([...schedulers].map(([id, scheduler]) => [id, scheduler.status()]))
  return {
    advance,
    admit(region: string, command: Command, entities: readonly string[]) {
      const scheduler = schedulers.get(region)
      if (!scheduler) throw Error('Unknown simulation region')
      return scheduler.admit(command, entities)
    },
    async observe<T>(regionId: string, tick: LiveTick, publication: WorldPublicationReference,
      read: (epoch: Epoch, session: ClientSession) => Promise<T>) {
      catalog.requireSource(publication)
      const admitted = { ...tick }
      const requireCurrent = () => {
        const status = schedulers.get(regionId)?.status()
        if (!status?.ready || status.fence !== admitted.fence || status.tick !== admitted.tick) {
          throw Error('Stale world observation tick')
        }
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
        await Promise.all([renewal, ...[...schedulers.values()].map(scheduler => scheduler.drain())])
        await lease.release(fence)
      })()
    },
  }
}
