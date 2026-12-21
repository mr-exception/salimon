import * as exact from '../crafting/exact.ts'
import { allocatePowerTick, type Generation, type PowerLedger, type PowerRequest } from '../power/powerLedger.ts'
import { add, cross, dot, length, scale, sub, type Vec3 } from '../world/vector.ts'
import { advanceRemoteBody, attitudeError, checkAxes, checkBody, checkedVector, rateDeficit, stepSeconds, torqueForAngularAcceleration,
  worldVector, zero, type Axes, type Body, type Wrench } from './rigid-body.ts'

type Condition = 'operational' | 'damaged' | 'destroyed'
type TargetKind = 'ship' | 'wreck' | 'station'
export interface RemoteRating {
  readonly revision: string
  readonly maxAttached: number
  readonly deploymentRangeM: number
  readonly maxWatts: number
  readonly poweredTicks: number
  readonly wearPerQ: string
  readonly priority: number
  readonly orientationGain: number
  readonly rateTolerance: number
  readonly angleTolerance: number
}

type Custody = { readonly kind: 'stored' } | {
  readonly kind: 'mounted' | 'unavailable'
  readonly targetId: string
  readonly mountId: string
  readonly frameId: string
}
export interface RemoteUnit {
  readonly id: string
  readonly durability: string
  readonly poweredTicks: number
  readonly custody: Custody
}
export type RemoteProgram =
  | { readonly kind: 'stop'; readonly targetId: string }
  | { readonly kind: 'match'; readonly targetId: string; readonly referenceId: string }
  | { readonly kind: 'align' | 'maintain'; readonly targetId: string; readonly referenceId: string; readonly relative: Axes }

export interface RemoteModule {
  readonly id: string
  readonly originShip: string
  readonly ratingRevision: string
  readonly tick: string
  readonly units: readonly RemoteUnit[]
  readonly program: RemoteProgram | null
}

type Jet = { readonly offsetM: Vec3; readonly forceNPerWatt: Vec3 }
export interface MountProof {
  readonly unitId: string
  readonly targetId: string
  readonly mountId: string
  readonly frameId: string
  readonly tick: string
  readonly condition: Condition
  readonly derating: number
  readonly allowed: boolean
  /** Each mode is a physical set of nozzles, supplied by the mount owner. */
  readonly modes: readonly (readonly Jet[])[]
}
export interface DeploymentProof extends MountProof {
  readonly originShip: string
  readonly fromM: Vec3
  readonly mountOffsetM: Vec3
  /** The physical owner has verified a completed clear transfer to this mount. */
  readonly placementVerified: boolean
  readonly requiredQ: number
}
export interface Target {
  readonly id: string
  readonly frameId: string
  readonly kind: TargetKind
  readonly tick: string
  readonly permitted: boolean
  readonly body: Body
  readonly external: Wrench
}
export interface Reference extends Axes {
  readonly id: string
  readonly tick: string
  readonly frameId: string
  readonly omega: Vec3
}
export type RemoteIntent =
  | { readonly kind: 'deploy'; readonly unitId: string; readonly targetId: string; readonly mountId: string }
  | { readonly kind: 'program'; readonly program: RemoteProgram }
  | { readonly kind: 'cancel'; readonly targetId: string }
  | { readonly kind: 'continue'; readonly targetId: string }

export interface RemoteInput {
  readonly tick: string
  readonly module: RemoteModule
  /** Rated installed properties, including upgrades, resolved from canonical equipment. */
  readonly rating: RemoteRating
  readonly target: Target | null
  readonly reference?: Reference
  readonly mounts: readonly MountProof[]
  readonly deployment?: DeploymentProof
  readonly power: PowerLedger
  readonly otherLoads: readonly PowerRequest[]
  readonly generation: Generation
}

const positive = (n: number) => Number.isFinite(n) && n > 0
const whole = (n: number) => Number.isSafeInteger(n) && n >= 0
const id = (value: string) => typeof value === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(value)
const tickValue = (value: string) => typeof value === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(value)
const consumer = (unit: RemoteUnit, kind: 'deploy' | 'thrust') =>
  'stabilization-' + kind + '-' + Buffer.from(unit.id).toString('base64url')
const noWrench: Wrench = { forceN: zero, torqueNm: zero }
const combine = (a: Wrench, b: Wrench): Wrench => ({ forceN: add(a.forceN, b.forceN), torqueNm: add(a.torqueNm, b.torqueNm) })

function checkProgram(program: RemoteProgram) {
  if (!id(program.targetId) || !['stop', 'match', 'align', 'maintain'].includes(program.kind) ||
      (program.kind !== 'stop' && !id(program.referenceId))) throw Error('Invalid stabilization program')
  if (program.kind === 'align' || program.kind === 'maintain') checkAxes(program.relative)
}

function checkInputs(inputs: RemoteInput) {
  const { tick, module, rating, target } = inputs
  if (!tickValue(tick) || !tickValue(module.tick) || BigInt(module.tick) >= BigInt(tick) ||
      !id(module.id) || !id(module.originShip) || !id(rating.revision) || module.ratingRevision !== rating.revision ||
      ![rating.maxAttached, rating.maxWatts, rating.poweredTicks, rating.priority].every(whole) ||
      ![rating.maxAttached, rating.maxWatts, rating.poweredTicks, rating.deploymentRangeM, rating.orientationGain,
        rating.rateTolerance, rating.angleTolerance].every(positive) ||
      new Set(module.units.map(unit => unit.id)).size !== module.units.length ||
      new Set(inputs.mounts.map(proof => proof.unitId)).size !== inputs.mounts.length ||
      exact.cmp(exact.decode(rating.wearPerQ), exact.ZERO) <= 0) throw Error('Invalid stabilization module or tick')
  if (module.program) checkProgram(module.program)
  const mounts = new Set<string>()
  for (const unit of module.units) {
    if (!id(unit.id) || !whole(unit.poweredTicks) || exact.cmp(exact.decode(unit.durability), exact.ZERO) < 0 ||
        !['stored', 'mounted', 'unavailable'].includes(unit.custody.kind)) throw Error('Invalid stabilization unit')
    if (unit.custody.kind === 'stored') continue
    const key = JSON.stringify([unit.custody.targetId, unit.custody.mountId])
    if (!id(unit.custody.targetId) || !id(unit.custody.mountId) || !id(unit.custody.frameId) ||
        (unit.custody.kind === 'mounted' && mounts.has(key))) throw Error('Invalid stabilization mount custody')
    if (unit.custody.kind === 'mounted') mounts.add(key)
  }
  if (mounts.size > rating.maxAttached) throw Error('Stabilization count exceeds installed rating')
  if (target) {
    if (!id(target.id) || !id(target.frameId) || target.tick !== tick || !['ship', 'wreck', 'station'].includes(target.kind)) {
      throw Error('Invalid stabilization target frame')
    }
    checkBody(target.body)
    checkedVector(target.external.forceN)
    checkedVector(target.external.torqueNm)
  }
}

function isMounted(proof: MountProof | undefined, target: Target | null, unitId: string, mountId: string): proof is MountProof {
  return !!proof && !!target && target.permitted === true && proof.allowed === true && proof.condition !== 'destroyed' &&
    ['operational', 'damaged'].includes(proof.condition) && Number.isFinite(proof.derating) && proof.derating > 0 && proof.derating <= 1 &&
    proof.unitId === unitId && proof.mountId === mountId && proof.targetId === target.id &&
    proof.frameId === target.frameId && proof.tick === target.tick && proof.modes.length > 0
}

function control(program: RemoteProgram, target: Target, reference: Reference | undefined, rating: RemoteRating) {
  let wanted = zero, correction = zero
  if (program.kind !== 'stop') {
    if (!reference || reference.id !== program.referenceId || reference.tick !== target.tick ||
        reference.frameId !== target.frameId) return undefined
    wanted = checkedVector(reference.omega)
    if (program.kind === 'align' || program.kind === 'maintain') {
      checkAxes(reference)
      correction = attitudeError(target.body, {
        heading: worldVector(reference, program.relative.heading), up: worldVector(reference, program.relative.up),
      })
    }
  }
  const rateError = sub(wanted, target.body.omega)
  if (length(rateError) <= rating.rateTolerance && length(correction) <= rating.angleTolerance) {
    return { settled: true, torqueNm: zero }
  }
  const desired = add(rateError, scale(correction, rating.orientationGain))
  return { settled: false, torqueNm: sub(torqueForAngularAcceleration(target.body, scale(desired, 1 / stepSeconds)),
    target.external.torqueNm) }
}

function modeWrench(axes: Axes, mode: readonly Jet[]) {
  if (!mode.length) throw Error('Empty stabilization mode')
  const wrench = mode.reduce((sum, jet) => {
    const forceN = worldVector(axes, checkedVector(jet.forceNPerWatt))
    const offsetM = worldVector(axes, checkedVector(jet.offsetM))
    return combine(sum, { forceN, torqueNm: cross(offsetM, forceN) })
  }, noWrench)
  checkedVector(wrench.forceN)
  checkedVector(wrench.torqueNm)
  return wrench
}

export function stepRemoteStabilization(inputs: RemoteInput, intent: RemoteIntent) {
  checkInputs(inputs)
  const { module, rating, tick, target, reference } = inputs
  const targetId = intent.kind === 'program' ? intent.program.targetId : intent.targetId
  if (!id(targetId) || (target && target.id !== targetId)) throw Error('Stabilization target mismatch')
  if (!['deploy', 'program', 'cancel', 'continue'].includes(intent.kind)) throw Error('Invalid stabilization intent')
  let program = module.program
  if (intent.kind === 'program') {
    checkProgram(intent.program)
    if (!target?.permitted || !module.units.some(unit => unit.custody.kind === 'mounted' && unit.custody.targetId === targetId)) {
      throw Error('Stabilization program requires a permitted mounted target')
    }
    program = intent.program
  }
  if (program && program.targetId !== targetId) throw Error('Active stabilization targets another body')
  if ((intent.kind === 'continue' || intent.kind === 'cancel') && !program &&
      !module.units.some(unit => unit.custody.kind !== 'stored' && unit.custody.targetId === targetId)) {
    throw Error('Stabilization has no custody on this target')
  }
  if (intent.kind === 'cancel') program = null
  const requests = [...inputs.otherLoads]
  let deploy: { unit: RemoteUnit; proof: DeploymentProof } | undefined
  if (intent.kind === 'deploy') {
    const unit = module.units.find(unit => unit.id === intent.unitId)
    const proof = inputs.deployment
    if (!unit || unit.custody.kind !== 'stored' || !isMounted(proof, target, intent.unitId, intent.mountId) || !proof ||
        proof.originShip !== module.originShip || proof.placementVerified !== true || proof.condition !== 'operational' ||
        !whole(proof.requiredQ) || proof.requiredQ === 0 || !id(intent.mountId) ||
        module.units.filter(unit => unit.custody.kind === 'mounted').length >= rating.maxAttached ||
        module.units.some(unit => unit.custody.kind === 'mounted' && unit.custody.targetId === targetId &&
          unit.custody.mountId === intent.mountId)) throw Error('Stabilization deployment denied')
    const body = target!.body
    const mount = add(body.positionM, worldVector(body, checkedVector(proof.mountOffsetM)))
    if (length(sub(mount, checkedVector(proof.fromM))) > rating.deploymentRangeM) throw Error('Stabilization mount out of range')
    // Resolve geometry before requesting power. A successful placement is
    // recorded only with its full deployment grant.
    for (const mode of proof.modes) modeWrench(body, mode)
    requests.push({ consumerId: consumer(unit, 'deploy'), watts: proof.requiredQ, priority: rating.priority,
      eligibility: 'ordinary', shortage: 'pause' })
    deploy = { unit, proof }
  }

  const probes = new Map(inputs.mounts.map(proof => [proof.unitId, proof]))
  const units = [...module.units].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(unit => {
    if (unit.custody.kind !== 'mounted' || unit.custody.targetId !== targetId ||
        (unit.custody.frameId === target?.frameId && isMounted(probes.get(unit.id), target, unit.id, unit.custody.mountId))) return unit
    return { ...unit, custody: { ...unit.custody, kind: 'unavailable' as const } }
  })
  const command = program && target?.permitted === true ? control(program, target, reference, rating) : undefined
  let residual = command?.torqueNm ?? zero
  const plans = new Map<string, { watts: number; wrench: Wrench }>()
  const wear = exact.decode(rating.wearPerQ)
  let available = 0
  if (program && target && command) {
    for (const unit of units) {
      if (unit.custody.kind !== 'mounted' || unit.custody.targetId !== targetId ||
          unit.poweredTicks >= rating.poweredTicks) continue
      const proof = probes.get(unit.id)!
      const useLimit = exact.div(exact.decode(unit.durability), wear)
      const max = Math.min(Math.floor(rating.maxWatts * proof.derating), Number(useLimit[0] / useLimit[1]))
      if (max <= 0) continue
      available++
      if (command.settled) continue
      let best: Wrench | undefined, requested = 0, improvement = 0
      for (const mode of proof.modes) {
        const wrench = modeWrench(target.body, mode)
        const projection = dot(wrench.torqueNm, residual)
        const squared = dot(wrench.torqueNm, wrench.torqueNm)
        if (!(projection > 0) || !(squared > 0)) continue
        const watts = Math.min(max, Math.ceil(projection / squared))
        const gain = length(residual) - length(sub(residual, scale(wrench.torqueNm, watts)))
        if (gain > improvement) { best = wrench; requested = watts; improvement = gain }
      }
      if (!best) continue
      plans.set(unit.id, { watts: requested, wrench: best })
      residual = sub(residual, scale(best.torqueNm, requested))
      requests.push({ consumerId: consumer(unit, 'thrust'), watts: requested, priority: rating.priority,
        eligibility: 'ordinary', shortage: 'degrade' })
    }
  }

  const power = allocatePowerTick(inputs.power, inputs.power.revision, requests, inputs.generation)
  const grants = new Map(power.grants.map(grant => [grant.consumerId, grant.fundedQ]))
  let wrench = noWrench, firedQ = 0, deployedQ = 0
  const updated = units.map(unit => {
    if (deploy?.unit.id === unit.id && grants.get(consumer(unit, 'deploy')) === deploy.proof.requiredQ) {
      deployedQ = deploy.proof.requiredQ
      return { ...unit, custody: { kind: 'mounted' as const, targetId, mountId: deploy.proof.mountId, frameId: deploy.proof.frameId } }
    }
    const plan = plans.get(unit.id)
    const paid = grants.get(consumer(unit, 'thrust')) ?? 0
    if (!plan || !paid) return unit
    const { forceN, torqueNm } = plan.wrench
    wrench = combine(wrench, { forceN: scale(forceN, paid), torqueNm: scale(torqueNm, paid) })
    firedQ += paid
    return { ...unit, poweredTicks: unit.poweredTicks + 1,
      durability: exact.encode(exact.sub(exact.decode(unit.durability), exact.mul(wear, exact.ratio(BigInt(paid))))) }
  })
  const shortfall = [...plans.values()].reduce((sum, plan) => sum + plan.watts, 0) > firedQ ||
    available < units.filter(unit => unit.custody.kind !== 'stored' && unit.custody.targetId === targetId).length ||
    (target !== null && rateDeficit(target.body, residual) > rating.rateTolerance)
  const coastingOnCourse = command !== undefined && target !== null && !plans.size &&
    rateDeficit(target.body, command.torqueNm) <= rating.rateTolerance
  const status = !program ? 'idle'
    : !command || !available ? 'interrupted'
    : command.settled ? 'settled'
    : !firedQ && !coastingOnCourse ? 'interrupted'
    : shortfall ? 'reduced' : 'active'

  if (status === 'interrupted' || (status === 'settled' && program?.kind !== 'maintain')) program = null
  return { module: { ...module, tick, program, units: updated }, power,
    target: target?.permitted === true ? advanceRemoteBody(target.body, wrench, target.external) : null,
    status, firedQ, deployedQ, wrench }
}
