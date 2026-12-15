import type { RegionResult } from '../../src/checkpoint-qualification/region.ts'
import { allocatePowerTick, configureSafetyReserve, releaseFlight, reserveFlight, type Generation, type PowerLedger, type PowerRequest } from '../../../client/src/flightPhysics/powerLedger.ts'
import { FlightSourceEpochError, type createFlightKernel, type FlightState } from '../../../client/src/flightPhysics/kernel.ts'
import { add, dot, length, normal, scale, sub, type Vec3 } from '../../../client/src/math.ts'
import { moduleFactor, moduleUseLimit, restoreModule, settleModuleUse, type ModuleDefinition, type ModuleState } from '../../../client/src/moduleProgression.ts'
import { decode, div, encode, ratio, sub as subtractExact } from '../../../client/src/exact.ts'
import { alignmentTolerance, applyRotation, brakeRotation, coastRotation, dt, rotateToward, turnAction,
  type AngularAction, type Rotation, type Turn } from './rotation.mts'

export const ratings = { ahead: 6000, reverse: 3000 } as const
const zero: Vec3 = [0, 0, 0]
const fixtureRate = 60
const noGeneration = { maxWatts: 0, availableQ: 0 }
type Mode = keyof typeof ratings

export type Program =
  | { readonly kind: 'orient'; readonly direction: Vec3 }
  | { readonly kind: 'burn'; readonly mode: Mode; readonly percent: number; readonly ticks?: number }
  | { readonly kind: 'coast'; readonly ticks: number }
  | { readonly kind: 'match'; readonly relativeMps: Vec3; readonly targetId?: string }
  | { readonly kind: 'brake' }

type Intent =
  | { readonly kind: 'configure-reserve'; readonly targetQ: number }
  | { readonly kind: 'enqueue'; readonly program: Program; readonly startTick: number; readonly budgetQ: number }
  | { readonly kind: 'cancel'; readonly programId: string }
  | { readonly kind: 'restart'; readonly programId: string; readonly budgetQ: number }

interface Command {
  readonly actor: string
  readonly requestId: string
  readonly expectedRevision: number
  readonly intent: Intent
}

interface Entry {
  readonly id: string
  readonly program: Program
  readonly startTick: number
  readonly elapsed: number
  readonly interrupted: boolean
  readonly turn?: Turn
}

export interface AuthorityState {
  readonly revision: number
  readonly tick: number
  readonly flight: FlightState
  readonly rotation: Rotation
  readonly power: PowerLedger
  readonly queue: readonly Entry[]
  readonly acceptedIds: readonly string[]
  readonly thruster?: ModuleState
}

interface Action {
  readonly linearW: number
  readonly mode?: Mode
  readonly angular?: AngularAction
  readonly entry: Entry
  readonly complete: boolean
}

type Outcome = 'idle' | 'waiting' | 'running' | 'completed' | 'interrupted'
export interface TickReceipt {
  readonly tick: number
  readonly status: Outcome
  readonly programId?: string
  readonly mode?: Mode
  readonly linearQ: number
  readonly angularQ: number
  readonly releasedQ: number
  readonly generatedQ: number
  readonly auxiliary: readonly { readonly consumerId: string; readonly fundedQ: number }[]
  readonly flight: FlightState
  readonly rotation: Rotation
}

interface TickInputs {
  readonly allowProgram?: boolean
  readonly actuatorFundingAvailable?: boolean
  readonly auxiliary?: readonly PowerRequest[]
  readonly generation?: Generation
}

const integer = (n: number) => Number.isSafeInteger(n) && n >= 0
const id = (value: string) => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)
const vector = (value: Vec3) => Array.isArray(value) && value.length === 3 &&
  [value[0], value[1], value[2]].every(Number.isFinite) && Number.isFinite(length(value))

function validProgram(program: Program, targets: ReadonlyMap<string, Vec3>): boolean {
  switch (program.kind) {
    case 'orient': return vector(program.direction) && length(program.direction) > 0
    case 'burn': return (program.mode === 'ahead' || program.mode === 'reverse') &&
      integer(program.percent) && program.percent <= 100 && (program.ticks === undefined || integer(program.ticks) && program.ticks > 0)
    case 'coast': return integer(program.ticks) && program.ticks > 0
    case 'match': return vector(program.relativeMps) &&
      (program.targetId === undefined || targets.has(program.targetId))
    case 'brake': return true
    default: return false
  }
}

// The caller supplies admitted shared-clock samples, not client timestamps.
export type ClockSample = Pick<Extract<RegionResult, { kind: 'active' }>, 'kind' | 'tick'> |
  Pick<Extract<RegionResult, { kind: 'suspended' }>, 'kind'>
type Rejection = 'authority' | 'duplicate' | 'stale' | 'invalid' | 'budget' | 'state'
type CommandResult =
  | { readonly kind: 'accepted'; readonly revision: number }
  | { readonly kind: 'rejected'; readonly reason: Rejection }

export class FlightProgramAuthority {
  private state: AuthorityState
  private readonly targets: ReadonlyMap<string, Vec3>
  private readonly owner: string
  private readonly kernel: ReturnType<typeof createFlightKernel>
  private readonly thrusterDefinition?: ModuleDefinition

  constructor(owner: string, kernel: ReturnType<typeof createFlightKernel>,
    state: Pick<AuthorityState, 'tick' | 'flight' | 'power' | 'thruster'>,
    targets: ReadonlyMap<string, Vec3> = new Map(), thrusterDefinition?: ModuleDefinition) {
    if (!id(owner) || !integer(state.tick) || !(state.flight.massKg > 0) || !Number.isFinite(state.flight.massKg) ||
        !(Math.abs(state.flight.epochS - state.tick * dt) <= 1e-8) || [...targets.values()].some(value => !vector(value))) {
      throw new RangeError('Invalid authority fixture')
    }
    this.owner = owner
    this.kernel = kernel
    if (state.thruster || thrusterDefinition) {
      if (!state.thruster || thrusterDefinition?.kind !== 'thruster') throw Error('Missing trusted thruster definition or state')
      this.thrusterDefinition = structuredClone(thrusterDefinition)
      restoreModule(this.thrusterDefinition, state.thruster)
      // The power ledger settles whole quanta. Reject a publication or restore
      // that could strand positive durability below its last payable quantum.
      const [, denominator] = div(decode(state.thruster.durability), decode(this.thrusterDefinition.wearPerUnit))
      if (denominator !== 1n) throw Error('Thruster durability must settle in whole power quanta')
    }
    this.state = { ...structuredClone(state), revision: 0, acceptedIds: [], queue: [],
      rotation: { heading: [1, 0, 0], up: [0, 1, 0], omega: zero } }
    this.targets = structuredClone(targets)
  }

  static resumeVerified(owner: string, kernel: ReturnType<typeof createFlightKernel>,
    state: AuthorityState, thrusterDefinition?: ModuleDefinition): FlightProgramAuthority {
    // The composing harness verifies the durable envelope before supplying it.
    const authority = new FlightProgramAuthority(owner, kernel, state, undefined, thrusterDefinition)
    authority.state = structuredClone(state)
    return authority
  }

  snapshot(): AuthorityState {
    return structuredClone(this.state)
  }

  dispatch(command: Command): CommandResult {
    const state = this.state
    const reject = (reason: Rejection): CommandResult => ({ kind: 'rejected', reason })
    if (command.actor !== this.owner) return reject('authority')
    if (!id(command.requestId)) return reject('invalid')
    if (state.acceptedIds.includes(command.requestId)) return reject('duplicate')
    if (state.revision !== command.expectedRevision || !integer(state.revision + 1)) return reject('stale')

    const { intent } = command
    let { queue, power } = state
    if (intent.kind === 'configure-reserve') {
      if (!integer(intent.targetQ) || intent.targetQ > power.capacityQ) return reject('invalid')
      power = configureSafetyReserve(power, power.revision, intent.targetQ)
    } else if (intent.kind === 'enqueue') {
      if (!integer(intent.startTick) || intent.startTick <= state.tick || !integer(intent.budgetQ) ||
          !validProgram(intent.program, this.targets)) return reject('invalid')
      if (intent.budgetQ > 0) {
        const reserved = reserveFlight(power, power.revision, command.requestId, intent.budgetQ)
        if (reserved.kind !== 'accepted') return reject('budget')
        power = reserved.state
      }
      queue = [...queue, { id: command.requestId, program: structuredClone(intent.program),
        startTick: intent.startTick, elapsed: 0, interrupted: false }]
    } else if (intent.kind === 'cancel' || intent.kind === 'restart') {
      const entry = queue.find(item => item.id === intent.programId)
      if (!entry || intent.kind === 'restart' && !entry.interrupted) return reject('state')
      const released = releaseFlight(power, power.revision, entry.id)
      power = released.state
      if (intent.kind === 'cancel') queue = queue.filter(item => item.id !== entry.id)
      else {
        if (!integer(intent.budgetQ) || intent.budgetQ === 0) return reject('invalid')
        const reserved = reserveFlight(power, power.revision, entry.id, intent.budgetQ)
        if (reserved.kind !== 'accepted') return reject('budget')
        power = reserved.state
        queue = queue.map(item => item.id === entry.id ? { ...item, interrupted: false, turn: undefined } : item)
      }
    } else return reject('invalid')
    this.state = { ...state, queue, power, revision: state.revision + 1,
      acceptedIds: [...state.acceptedIds, command.requestId] }
    return { kind: 'accepted', revision: this.state.revision }
  }

  advance(clock: ClockSample, inputs?: TickInputs): TickReceipt | undefined {
    if (clock.kind !== 'active' || clock.tick !== String(this.state.tick + 1)) return undefined
    const next = this.step(this.state, inputs)
    if (!next) return undefined
    this.state = next.state
    return structuredClone(next.receipt)
  }

  preview(ticks: number): readonly TickReceipt[] {
    return this.project(ticks).receipts
  }

  /** Read-only and bounded. Generation is a finite offer, not a fuel queue. */
  forecast(ticks: number, inputs: Pick<TickInputs, 'auxiliary' | 'generation'> = {}) {
    const opening = this.state
    const { receipts, state, remainingGenerationQ, minimumSafetyQ, queueClearTick, firstShortfallTick,
      firstProgramInterruptionTick } = this.project(ticks, inputs, true)
    const consumedQ = receipts.reduce((sum, receipt) => sum + BigInt(receipt.linearQ) + BigInt(receipt.angularQ)
      + receipt.auxiliary.reduce((auxiliary, grant) => auxiliary + BigInt(grant.fundedQ), 0n), 0n)
    return {
      openingRevision: opening.revision, massKg: opening.flight.massKg, projectedTicks: receipts.length,
      durationTicks: queueClearTick === null ? null : queueClearTick - opening.tick,
      firstProgramInterruptionTick,
      firstShortfallTick, fullyFundedTicks: firstShortfallTick === null ? receipts.length : firstShortfallTick - opening.tick - 1,
      minimumSafetyQ, remainingGenerationQ,
      spentQ: consumedQ.toString(), generatedQ: ((BigInt(inputs.generation?.availableQ ?? 0)) - BigInt(remainingGenerationQ)).toString(),
      wear: opening.thruster?.durability && state.thruster?.durability
        ? encode(subtractExact(decode(opening.thruster.durability), decode(state.thruster.durability))) : null,
      trajectory: receipts.length === ticks ? 'horizon-reached' : 'unqualified-step',
      receipts, endingPower: structuredClone(state.power),
    }
  }

  private project(ticks: number, inputs: Pick<TickInputs, 'auxiliary' | 'generation'> = {}, stopAtSourceBoundary = false) {
    if (!integer(ticks) || ticks > 3600) throw new RangeError('Invalid fixture preview horizon')
    let state = this.state
    const generation = inputs.generation ?? noGeneration
    if (!integer(generation.availableQ) || !integer(generation.maxWatts)) throw new RangeError('Invalid generation offer')
    let remainingGenerationQ = generation.availableQ, minimumSafetyQ = state.power.safetyQ
    let queueClearTick = state.queue.length ? null : state.tick, firstShortfallTick: number | null = null
    let firstProgramInterruptionTick: number | null = null
    const result: TickReceipt[] = []
    for (let i = 0; i < ticks; i++) {
      let next
      try {
        next = this.step(state, { auxiliary: inputs.auxiliary, generation: { ...generation, availableQ: remainingGenerationQ } })
      } catch (error) {
        if (stopAtSourceBoundary && error instanceof FlightSourceEpochError) break
        throw error
      }
      if (!next) break
      if (firstProgramInterruptionTick === null && next.receipt.status === 'interrupted' && !state.queue[0]?.interrupted) {
        firstProgramInterruptionTick = next.receipt.tick
      }
      state = next.state
      result.push(next.receipt)
      remainingGenerationQ -= next.receipt.generatedQ
      minimumSafetyQ = Math.min(minimumSafetyQ, state.power.safetyQ, next.minimumSafetyQ)
      if (queueClearTick === null && !state.queue.length) queueClearTick = state.tick
      if (firstShortfallTick === null && next.powerShortfall) {
        firstShortfallTick = state.tick
      }
    }
    return { receipts: structuredClone(result), state, remainingGenerationQ, minimumSafetyQ, queueClearTick,
      firstShortfallTick, firstProgramInterruptionTick }
  }

  private step(state: AuthorityState, inputs: TickInputs = {}): {
    state: AuthorityState; receipt: TickReceipt; minimumSafetyQ: number; powerShortfall: boolean
  } | undefined {
    const tick = state.tick + 1, revision = state.revision + 1
    if (!integer(tick) || !integer(revision)) return undefined
    const first = state.queue[0]
    const active = inputs.allowProgram !== false && first && tick >= first.startTick && !first.interrupted
    const action = active ? this.plan(first, state) : undefined
    const plannedLinearW = action?.linearW ?? 0
    let linearW = plannedLinearW
    if (plannedLinearW && state.thruster && this.thrusterDefinition) {
      const [n, d] = moduleUseLimit(this.thrusterDefinition, state.thruster)
      const availableQ = n / d
      if (availableQ < BigInt(plannedLinearW)) linearW = Number(availableQ)
    }
    const requestedW = linearW + (action?.angular?.watts ?? 0)
    const flightRequested = first && requestedW > 0 && inputs.actuatorFundingAvailable !== false
    const requests = flightRequested ? [...inputs.auxiliary ?? [], {
      consumerId: first.id, eligibility: 'flight', priority: 0, watts: requestedW, shortage: 'pause',
    } as const] : inputs.auxiliary ?? []
    const allocation = allocatePowerTick(state.power, state.power.revision, requests, inputs.generation ?? noGeneration)
    const flightGrant = flightRequested ? allocation.grants.find(grant => grant.consumerId === first.id) : undefined
    const funded = requestedW <= (flightGrant?.fundedQ ?? 0)
    const interrupted = Boolean(action && (!funded || linearW < plannedLinearW))
    const paid = funded ? action : undefined
    const linearQ = paid ? linearW : 0, angularQ = paid?.angular?.watts ?? 0
    const poweredDt = linearQ > 0 && linearQ < plannedLinearW ? dt * linearQ / plannedLinearW : dt
    const thrust = linearQ === 0 ? undefined : {
      direction: scale(state.rotation.heading, paid?.mode === 'reverse' ? -1 : 1),
      powerW: plannedLinearW, fundedJ: linearQ * dt,
    }
    let motion = this.kernel.step(state.flight, poweredDt, thrust)
    if (motion.kind === 'advanced' && poweredDt < dt) motion = this.kernel.step(motion.state, dt - poweredDt)
    // Contact settlement needs a separate authority policy for fractional
    // energy. The vacuum qualification refuses to publish such a tick.
    if (motion.kind !== 'advanced') return undefined
    const rotation = paid?.angular ? applyRotation(state.rotation, paid.angular) : coastRotation(state.rotation)
    const completed = Boolean(paid?.complete && !interrupted)
    const release = completed && first ? releaseFlight(allocation.state, allocation.state.revision, first.id) : undefined
    const queue = completed ? state.queue.slice(1) :
      action && first ? [{ ...action.entry, elapsed: interrupted ? first.elapsed : action.entry.elapsed,
        interrupted, turn: interrupted ? undefined : action.entry.turn }, ...state.queue.slice(1)] : state.queue
    const status: Outcome = completed ? 'completed' : interrupted || first?.interrupted ? 'interrupted'
      : action ? 'running' : first ? 'waiting' : 'idle'
    const thruster = state.thruster && this.thrusterDefinition && linearQ
      ? settleModuleUse(this.thrusterDefinition, state.thruster, { kind: 'energyQ', amount: ratio(BigInt(linearQ)) }) : state.thruster
    const next = { ...state, revision, tick, rotation, flight: motion.state, ...(thruster ? { thruster } : {}),
      power: release?.state ?? allocation.state, queue }
    return { state: next, powerShortfall: !funded || allocation.grants.some(grant => grant.fundedQ < grant.requestedQ),
      minimumSafetyQ: allocation.state.safetyQ - allocation.replenishedSafetyQ,
      receipt: { tick, status, programId: first?.id, mode: linearQ ? paid?.mode : undefined,
      linearQ, angularQ, generatedQ: allocation.generatedQ,
      auxiliary: allocation.grants.filter(grant => grant !== flightGrant), releasedQ: release?.kind === 'accepted' ? release.releasedQ : 0, rotation, flight: motion.state } }
  }

  private plan(entry: Entry, state: AuthorityState): Action {
    const { program } = entry
    const { rotation, flight } = state
    if (program.kind === 'coast') return this.elapsed(entry, 0, undefined, program.ticks)
    if (program.kind === 'burn') {
      if (program.percent > 0) {
        const angular = brakeRotation(rotation)
        if (angular) return { linearW: 0, angular, entry, complete: false }
      }
      return this.elapsed(entry, Math.floor(this.rating(state, program.mode) * program.percent / 100), program.mode, program.ticks)
    }
    if (entry.turn) return this.turn(entry, entry.turn)
    const settle = brakeRotation(rotation)
    if (settle) return { linearW: 0, angular: settle, entry, complete: false }
    if (program.kind === 'orient') {
      const turn = rotateToward(rotation, normal(program.direction))
      return turn ? this.turn(entry, turn) : { linearW: 0, entry, complete: true }
    }
    const target = program.kind === 'brake' ? zero
      : add(program.relativeMps, program.targetId === undefined ? zero : this.targets.get(program.targetId)!)
    const error = sub(target, flight.velocityMps), remaining = length(error)
    const errorDirection = normal(error)
    const mode = dot(rotation.heading, errorDirection) < 0 ? 'reverse' : 'ahead'
    const sign = mode === 'reverse' ? -1 : 1
    const watts = Math.min(this.rating(state, mode), Math.floor(remaining * flight.massKg * fixtureRate))
    if (watts === 0) return { linearW: 0, entry, complete: true }
    const heading = scale(errorDirection, sign)
    if (length(sub(rotation.heading, heading)) > alignmentTolerance) {
      const turn = rotateToward(rotation, heading)
      if (turn) return this.turn(entry, turn)
    }
    // Round down to the last whole quantum. The fixture tolerance is one
    // quantum of impulse per kg, plus floating-point roundoff.
    return { linearW: watts, mode, entry, complete: false }
  }

  private rating(state: AuthorityState, mode: Mode): number {
    if (!state.thruster || !this.thrusterDefinition) return ratings[mode]
    const [n, d] = moduleFactor(this.thrusterDefinition, state.thruster, mode === 'ahead' ? 'aheadPower' : 'reversePower')
    const watts = Number(BigInt(ratings[mode]) * n / d)
    if (!integer(watts)) throw Error('Invalid configured thruster power')
    return watts
  }

  private elapsed(entry: Entry, linearW: number, mode: Mode | undefined, ticks: number | undefined): Action {
    const elapsed = entry.elapsed + 1
    return { linearW, mode, entry: { ...entry, elapsed }, complete: elapsed === ticks }
  }

  private turn(entry: Entry, turn: Turn): Action {
    const last = turn.step + 1 === turn.halfTicks * 2
    return { linearW: 0, angular: turnAction(turn),
      entry: { ...entry, turn: last ? undefined : { ...turn, step: turn.step + 1 } },
      complete: last && entry.program.kind === 'orient' }
  }
}
