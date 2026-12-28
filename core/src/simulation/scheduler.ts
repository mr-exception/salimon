import { log } from '../log'
import type { worldEpochAfterTicks } from '../world/epoch'

export type Epoch = ReturnType<typeof worldEpochAfterTicks>
export interface SimulationTick {
  readonly regionId: string
  readonly tick: string
  readonly fence: number
  readonly epoch: Epoch
}
export interface SimulationCommand<Command> {
  readonly sequence: string
  readonly entities: readonly string[]
  readonly command: Command
}
export interface SimulationEffect<Effect> {
  readonly entities: readonly string[]
  readonly payload: Effect
}

export interface RegionDomain<State, Command, Effect, Receipt> {
  /** Pure and synchronous. Return null if a contact or other dependency makes
   * advancement unsafe with the supplied blocked entities.
   */
  step(state: Readonly<State>, context: SimulationTick, commands: readonly SimulationCommand<Command>[],
    blocked: ReadonlySet<string>): { state: State; effects: readonly SimulationEffect<Effect>[] } | null
  /** Applies a verified durable result. Transport only sees published revisions. */
  reconcile(state: Readonly<State>, result: Receipt): State
}

export interface RegionLimits {
  readonly catchUpSteps: number
  readonly tickDebt: number
  readonly queuedCommands: number
  readonly pendingEffects: number
  readonly snapshotEveryTicks: number
}

type StopReason = 'clock' | 'ownership' | 'checkpoint' | 'debt' | 'storage' | 'domain' | 'shutdown'
type Pending<Receipt> = {
  readonly entities: readonly string[]
  readonly task: Promise<void>
  result?: { readonly receipt: Receipt }
}

export const simulationId = (id: string) => typeof id === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(id)
const validEntities = (entities: readonly string[]) =>
  Array.isArray(entities) && entities.length > 0 && entities.every(simulationId) &&
  new Set(entities).size === entities.length

export function verifyEffectEntities(effects: readonly SimulationEffect<unknown>[], pending: Set<string>) {
  for (const effect of effects) {
    if (!validEntities(effect.entities) || effect.entities.some(entity => pending.has(entity))) {
      throw Error('Overlapping simulation effects')
    }
    effect.entities.forEach(entity => pending.add(entity))
  }
}

export class RegionScheduler<State, Command, Effect, Receipt> {
  private sequence = 0n
  private queue: SimulationCommand<Command>[] = []
  private pending: Pending<Receipt>[] = []
  private publishing: Promise<void> | undefined
  private reason: StopReason | undefined
  private blocked = false
  private due: bigint

  constructor(
    private tick: bigint,
    private state: State,
    private readonly domain: RegionDomain<State, Command, Effect, Receipt>,
    private readonly limits: RegionLimits,
    private readonly context: (tick: bigint) => SimulationTick,
    private readonly live: () => boolean,
    private readonly commit: (context: SimulationTick, effect: Effect) => Promise<Receipt>,
    private readonly publish: (context: SimulationTick, state: Readonly<State>) => Promise<void>,
  ) {
    this.due = tick
  }

  status() {
    const { tick, fence } = this.context(this.tick)
    const ready = this.live() && !this.reason && !this.blocked
    return { tick, fence, ready, accepting: ready && this.queue.length < this.limits.queuedCommands,
      lagTicks: (this.due - this.tick).toString(), queuedCommands: this.queue.length,
      pendingEffects: this.pending.length, reason: this.reason ?? (!this.live() ? 'ownership' : this.blocked ? 'pending' : null) }
  }

  admit(command: Command, entities: readonly string[]) {
    if (!this.status().accepting || !validEntities(entities)) throw Error('Simulation admission unavailable')
    const entry = { sequence: (++this.sequence).toString(), entities: [...entities], command: structuredClone(command) }
    this.queue.push(entry)
    return entry.sequence
  }

  pulse(due: bigint) {
    if (due < this.due) { this.fail('clock'); return }
    this.due = due
    if (this.reason || !this.live()) return
    if (due - this.tick > BigInt(this.limits.tickDebt)) { this.fail('debt'); return }
    try {
      this.reconcile()
      for (let steps = 0; steps < this.limits.catchUpSteps && this.tick < due && this.live(); steps++) {
        const pending = new Set(this.pending.flatMap(effect => effect.entities))
        const waiting = new Set(pending)
        const ordered = this.queue.filter(entry => {
          if (!entry.entities.some(entity => waiting.has(entity))) return true
          // Do not overtake an earlier conflicting command.
          entry.entities.forEach(entity => waiting.add(entity))
          return false
        })
        const eligible = new Set(ordered.map(entry => entry.sequence))
        const context = this.context(this.tick + 1n)
        const step = this.domain.step(this.state, context, ordered, pending)
        if (!step || this.pending.length + step.effects.length > this.limits.pendingEffects) {
          this.blocked = true
          return
        }
        verifyEffectEntities(step.effects, pending)
        if (!this.live()) { this.fail('ownership'); return }
        this.blocked = false
        this.tick++
        this.state = step.state
        this.queue = this.queue.filter(entry => !eligible.has(entry.sequence))
        for (const effect of step.effects) {
          const contextEffect = structuredClone(effect.payload)
          const operation: Pending<Receipt> = {
            entities: [...effect.entities],
            task: Promise.resolve().then(() => this.commit(context, contextEffect))
              .then(receipt => { operation.result = { receipt } })
              .catch(error => this.fail('storage', error, { during: 'commit', causalTick: context.tick, entities: effect.entities })),
          }
          this.pending.push(operation)
        }
        if (!this.publishing && !this.pending.length && this.tick % BigInt(this.limits.snapshotEveryTicks) === 0n) {
          const snapshot = structuredClone(this.state)
          this.publishing = Promise.resolve().then(() => this.publish(context, snapshot))
            .catch(error => this.fail('storage', error, { during: 'publish', causalTick: context.tick })).finally(() => { this.publishing = undefined })
        }
      }
    } catch (error) { this.fail('domain', error) }
  }

  stop(reason: StopReason) { this.reason ??= reason }

  /** Only a new process brings a stopped region back, so its first failure is the one to find in the log. Work that was
   * already on its way can still fail for another reason. */
  private fail(reason: StopReason, error?: unknown, details: Readonly<Record<string, unknown>> = {}) {
    const { regionId, tick, fence } = this.context(this.tick)
    log('error', 'core.region_failed', { regionId, reason, ...(this.reason && { stoppedBy: this.reason }), tick, fence,
      lagTicks: (this.due - this.tick).toString(), queuedCommands: this.queue.length, pendingEffects: this.pending.length, ...details }, error)
    this.stop(reason)
  }

  settledSnapshot(earliestTick = 0n) {
    if ((this.reason && this.reason !== 'shutdown') || this.tick < earliestTick) return null
    try {
      this.reconcile()
      if (this.pending.length) return null
      return { tick: this.context(this.tick), state: structuredClone(this.state) }
    } catch (error) {
      this.fail('domain', error)
      return null
    }
  }

  async drain() {
    await Promise.all([...this.pending.map(effect => effect.task), this.publishing])
    // No new tick or publication during shutdown. The persistence owner can
    // reconcile any acknowledged receipt the next time it activates.
  }

  private reconcile() {
    // Completions can arrive in either order. Apply them in dispatch order
    // and keep later effects blocked until their predecessors settle.
    while (this.pending[0]?.result) {
      this.state = this.domain.reconcile(this.state, this.pending[0].result.receipt)
      this.pending.shift()
    }
  }
}
