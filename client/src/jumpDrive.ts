import * as q from './exact.ts'
import { add, finiteVector, length, scale, subtract, type Vec3 } from './flightPhysics/geometry.ts'
import { allocatePowerTick, releaseFlight, reserveFlight, type PowerLedger } from './flightPhysics/powerLedger.ts'
import { BASE_JUMP_PERCENT, LIGHT_SPEED_MPS, quoteJump } from './jumpPricing.ts'
import { moduleCondition, moduleFactor, settleModuleUse, type ModuleDefinition, type ModuleState } from './moduleProgression.ts'

export type JumpIntent = { readonly kind: 'manual'; readonly lightSeconds: string } |
  { readonly kind: 'discovered'; readonly targetId: string }
interface JumpCase { readonly id: string; readonly intent: JumpIntent }
interface Pending extends JumpCase {
  readonly target: Vec3
  readonly chargeQ: number
  readonly drive: ModuleState
}
interface Outcome extends JumpCase {
  readonly result: 'arrived' | 'cancelled'
  readonly position: Vec3
  readonly chargeQ: number
}
export interface JumpState {
  readonly revision: number
  readonly ownerId: string
  readonly position: Vec3
  readonly velocity: Vec3
  readonly forward: Vec3
  readonly massKg: number
  readonly enginesOff: boolean
  readonly assistActive: boolean
  readonly drive: ModuleState | null
  readonly passengers: readonly string[]
  readonly cargo: readonly string[]
  readonly power: PowerLedger
  readonly pending: Pending | null
  readonly outcomes: Readonly<Record<string, Outcome>>
}
export interface JumpEnvironment {
  readonly phase: 'space' | 'stable-orbit' | 'unstable-orbit' | 'atmosphere' | 'surface'
  /** Regions must attest complete coverage of origin and candidate target at the current epoch. */
  readonly verified: (origin: Vec3, target: Vec3) => boolean
  readonly destinationReady: boolean
  readonly hazards: readonly { readonly centre: Vec3; readonly radiusM: number }[]
  readonly chart: ReadonlyMap<string, Vec3>
  readonly definition: ModuleDefinition
  readonly maximumSpeedMps: number
  readonly minimumDurability: string
  readonly alignmentToleranceM: number
  readonly clearanceM: number
}

const samePoint = (a: Vec3, b: Vec3) => a.every((value, i) => value === b[i])
const reservationId = (id: string) => `jump-${id}`
const intentValue = (intent: JumpIntent) => intent.kind === 'manual' ? intent.lightSeconds : intent.targetId
const sameIntent = (a: JumpIntent, b: JumpIntent) => a.kind === b.kind && intentValue(a) === intentValue(b)

function authorize(state: JumpState, actorId: string, id: string) {
  if (!actorId || actorId !== state.ownerId) throw Error('Jump unavailable to this operator')
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(id)) throw Error('Invalid jump operation ID')
}
function nextRevision(state: JumpState, expected: number) {
  if (!Number.isSafeInteger(expected) || expected < 0 || state.revision !== expected || !Number.isSafeInteger(expected + 1)) {
    throw Error('Stale jump revision')
  }
  return expected + 1
}

/** A known marker suggests a line of travel. It cannot change the forward-vector displacement law. */
export function discoveredJumpDirection(origin: Vec3, id: string, chart: ReadonlyMap<string, Vec3>) {
  const marker = chart.get(id)
  if (!marker) throw Error('Target unavailable')
  const offset = finiteVector(subtract(finiteVector(marker), finiteVector(origin)))
  const distance = length(offset)
  if (!Number.isFinite(distance) || distance <= 0) throw Error('Target unavailable')
  return { direction: scale(offset, 1 / distance), lightSeconds: q.div(q.decimal(distance), q.ratio(BigInt(LIGHT_SPEED_MPS))), marker }
}

function candidate(state: JumpState, intent: JumpIntent, env: JumpEnvironment) {
  if (state.enginesOff !== true) throw Error('Jump unavailable — shut down propulsion engines')
  if (state.assistActive || (env.phase !== 'space' && env.phase !== 'stable-orbit')) throw Error('Unsafe jump departure')
  const drive = state.drive
  const min = q.decode(env.minimumDurability)
  if (!drive || env.definition.kind !== 'jumpDrive' || q.cmp(min, q.ZERO) < 0 || !moduleCondition(env.definition, drive).operational ||
      q.cmp(q.decode(drive.durability), min) < 0) throw Error('Jump Drive unavailable')
  const speedMps = length(finiteVector(state.velocity))
  if (!Number.isFinite(env.maximumSpeedMps) || env.maximumSpeedMps <= 0 || env.maximumSpeedMps >= LIGHT_SPEED_MPS || speedMps > env.maximumSpeedMps) {
    throw Error('Jump speed outside the qualified range')
  }
  if (![env.clearanceM, env.alignmentToleranceM].every(value => Number.isFinite(value) && value >= 0)) throw Error('Invalid clearance profile')
  const forward = finiteVector(state.forward)
  const axisLength = length(forward)
  if (Math.abs(axisLength - 1) > 1e-12) throw Error('Invalid jump forward axis')
  const plan = intent.kind === 'discovered' ? discoveredJumpDirection(state.position, intent.targetId, env.chart) : null
  const lightSeconds = plan ? plan.lightSeconds : q.decode(intentValue(intent))
  const percent = q.number(q.mul(q.ratio(BigInt(BASE_JUMP_PERCENT)), moduleFactor(env.definition, drive, 'n')))
  const price = quoteJump({ massKg: state.massKg, speedMps, percent, lightSeconds, impulsePerJoule: 1 })
  const position = finiteVector(state.position)
  const target = finiteVector(add(position, scale(forward, price.distanceMetres / axisLength)))
  if (samePoint(target, position) || !env.verified(position, target)) throw Error('Jump destination unavailable')
  if (plan && length(subtract(target, plan.marker)) > env.alignmentToleranceM) throw Error('Paid alignment required')
  for (const hazard of env.hazards) {
    const radius = hazard.radiusM + env.clearanceM
    const centre = finiteVector(hazard.centre)
    if (!Number.isFinite(radius) || hazard.radiusM < 0 || length(finiteVector(subtract(position, centre))) <= radius ||
        length(finiteVector(subtract(target, centre))) <= radius) throw Error('Jump destination unavailable')
  }
  if (price.chargeQ > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Insufficient unreserved Core charge')
  const wear = settleModuleUse(env.definition, drive, { kind: 'energyQ', amount: q.ratio(price.chargeQ) })
  return { target, chargeQ: Number(price.chargeQ), wear }
}

/** The caller publishes this candidate with a revision compare-and-swap before showing staging. */
export function beginJump(state: JumpState, actorId: string, request: JumpCase, expected: number, env: JumpEnvironment): JumpState {
  authorize(state, actorId, request.id)
  const previous = Object.hasOwn(state.outcomes, request.id) ? state.outcomes[request.id] : undefined
  const replay = previous ?? (state.pending?.id === request.id ? state.pending : undefined)
  if (replay) {
    if (!sameIntent(replay.intent, request.intent)) throw Error('Jump ID conflicts with recorded intent')
    return state
  }
  const revision = nextRevision(state, expected)
  if (state.pending) throw Error('A jump is already staging')
  const { target, chargeQ } = candidate(state, request.intent, env)
  const reserved = reserveFlight(state.power, state.power.revision, reservationId(request.id), chargeQ)
  if (reserved.kind !== 'accepted') throw Error('Insufficient unreserved Core charge')
  const pending = { id: request.id, intent: structuredClone(request.intent), target, chargeQ, drive: structuredClone(state.drive!) }
  return { ...state, revision, pending, power: reserved.state }
}

/** Publish position, power, wear and the idempotent result in one snapshot replacement. */
export function finishJump(state: JumpState, actorId: string, id: string, expected: number,
  action: 'commit' | 'cancel', env: JumpEnvironment): JumpState {
  authorize(state, actorId, id)
  if (Object.hasOwn(state.outcomes, id)) return state
  const revision = nextRevision(state, expected)
  const pending = state.pending
  if (!pending || pending.id !== id) throw Error('Unknown pending jump')
  const consumerId = reservationId(id)
  if (state.power.reservations.find(item => item.consumerId === consumerId)?.remainingQ !== pending.chargeQ) {
    throw Error('Jump reservation changed')
  }
  let power = state.power, drive = state.drive, position = state.position
  if (action === 'commit') {
    if (!env.destinationReady) throw Error('Jump destination is still loading')
    const current = candidate(state, pending.intent, env)
    if (pending.chargeQ !== current.chargeQ || !samePoint(pending.target, current.target) ||
        JSON.stringify(pending.drive) !== JSON.stringify(state.drive)) throw Error('Jump conditions changed')
    const spent = allocatePowerTick(power, power.revision, [{ consumerId, eligibility: 'flight', priority: 0,
      watts: pending.chargeQ, shortage: 'pause' }], { maxWatts: 0, availableQ: 0 })
    if (spent.spentQ !== pending.chargeQ) throw Error('Jump reservation cannot fund this quote')
    power = spent.state
    drive = current.wear
    position = current.target
  }
  const released = releaseFlight(power, power.revision, consumerId)
  if (released.kind !== 'accepted') throw Error('Jump reservation unavailable')
  const arrived = action === 'commit'
  const outcome = { id, intent: pending.intent, result: arrived ? 'arrived' as const : 'cancelled' as const,
    position, chargeQ: arrived ? pending.chargeQ : 0 }
  return { ...state, revision, power: released.state, drive, position, pending: null,
    outcomes: { ...state.outcomes, [id]: outcome } }
}
