import { add, cross, dot, length, normal, rotateVector, scale, sub, type Vec3 } from '../world/vector.ts'
import { moduleFactor, moduleUseLimit, restoreModule, settleModuleUse,
  type ModuleDefinition, type ModuleState } from '../ship/module-progression.ts'
import { number as exactNumber, ratio } from '../crafting/exact.ts'
import { curvedSphere, finiteVector } from './geometry.ts'
import { createFlightStepper, type Contact, type FlightState } from './kernel.ts'
import { allocatePowerTick, releaseFlight, reserveFlight, type Generation, type PowerLedger,
  type PowerRequest } from '../power/powerLedger.ts'
import { dt, type Rotation } from './rotation.ts'

export type RelativeProgram = {
  readonly id: string
  readonly targetId: string
  readonly clearanceM: number
} & ({ readonly kind: 'rendezvous' | 'hold-position'; readonly targetLocalOffsetM: Vec3 } |
  { readonly kind: 'match-velocity' | 'match-orientation' })

export interface TargetSample {
  readonly id: string
  readonly tick: number
  readonly epochS: number
  readonly frameId: string
  readonly radiusM: number
  readonly positionM: Vec3
  readonly velocityMps: Vec3
  readonly accelerationMps2: Vec3
  readonly rotation: Rotation
  readonly angularAccelerationRadS2: Vec3
  readonly terminal?: boolean
}

export interface RelativeFlightState {
  readonly tick: number
  readonly flight: FlightState
  readonly rotation: Rotation
  readonly inertiaKgM2: number
  readonly hullRadiusM: number
  readonly power: PowerLedger
  readonly actuator: ModuleState
  readonly program: RelativeProgram | null
}

type Sweeper = Parameters<typeof createFlightStepper>[3]

interface Environment {
  target(id: string, tick: number, epochS: number): TargetSample | null
  transform?(target: TargetSample, frameId: string): TargetSample | null
  checkEpoch(epochS: number): void
  gravity(positionM: Vec3, epochS: number): Vec3
  sweep: Sweeper
  electricalLoads?(state: RelativeFlightState): { readonly loads: readonly PowerRequest[]; readonly generation: Generation }
}

export interface Actuation {
  readonly aheadWatts: number
  readonly reverseWatts: number
  readonly rotationWatts: number
  readonly torqueNm: number
  readonly maxAngularSpeedRadS: number
  readonly priority: number
  readonly module: ModuleDefinition
}

export interface RelativeTuning {
  readonly positionGain: number
  readonly velocityGain: number
  readonly orientationGain: number
  readonly approachSpeedMps: number
  readonly alignmentRad: number
  readonly positionToleranceM: number
  readonly velocityToleranceMps: number
  readonly orientationToleranceRad: number
  readonly angularVelocityToleranceRadS: number
}

interface Errors {
  readonly positionM: Vec3
  readonly velocityMps: Vec3
  readonly orientationRad: number
  readonly angularVelocityRadS: number
  readonly clearanceM: number
}

type Outcome = 'complete' | 'target-lost' | 'target-stale' | 'unsafe-clearance' |
  'insufficient-energy' | 'insufficient-capability' | 'flight-rejected' | 'contact'

const zero: Vec3 = [0, 0, 0]
const finitePositive = (value: number) => Number.isFinite(value) && value > 0
const wholeNonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0
const validId = (id: string) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
const tracksPosition = (program: RelativeProgram): program is Extract<RelativeProgram, { targetLocalOffsetM: Vec3 }> =>
  program.kind === 'rendezvous' || program.kind === 'hold-position'
const magnitudeLimit = (vector: Vec3, upper: number): Vec3 => {
  const size = length(vector)
  return size > upper ? scale(vector, upper / size) : vector
}

function checkRotation(rotation: Rotation) {
  finiteVector(rotation.heading)
  finiteVector(rotation.up)
  finiteVector(rotation.omega)
  if (Math.abs(length(rotation.heading) - 1) > 1e-8 || Math.abs(length(rotation.up) - 1) > 1e-8 ||
      Math.abs(dot(rotation.heading, rotation.up)) > 1e-8) throw new RangeError('Invalid flight attitude basis')
}

function localOffset(rotation: Rotation, vector: Vec3) {
  const right = cross(rotation.up, rotation.heading)
  return add(add(scale(right, vector[0]), scale(rotation.up, vector[1])), scale(rotation.heading, vector[2]))
}

function attitudeError(current: Rotation, wanted: Rotation) {
  const crossHeading = cross(current.heading, wanted.heading)
  const sin = length(crossHeading)
  const angle = Math.atan2(sin, dot(current.heading, wanted.heading))
  const axis = sin > 1e-12 ? normal(crossHeading) : current.up
  const alignedUp = rotateVector(current.up, axis, angle)
  const roll = Math.atan2(dot(wanted.heading, cross(alignedUp, wanted.up)), dot(alignedUp, wanted.up))
  return add(scale(axis, angle), scale(wanted.heading, roll))
}

function advanceAttitude(current: Rotation, delta: Vec3, seconds: number): Rotation {
  const omega = add(current.omega, delta)
  const mean = scale(add(current.omega, omega), 0.5)
  return { heading: normal(rotateVector(current.heading, mean, seconds)),
    up: normal(rotateVector(current.up, mean, seconds)), omega }
}

function guidance(state: RelativeFlightState, program: RelativeProgram, target: TargetSample, tuning: RelativeTuning,
  gravity: Vec3, rotationLimit: number) {
  const offset = tracksPosition(program) ? localOffset(target.rotation, program.targetLocalOffsetM) : zero
  const offsetRate = cross(target.rotation.omega, offset)
  const offsetAcceleration = add(cross(target.angularAccelerationRadS2, offset), cross(target.rotation.omega, offsetRate))
  const positionError = finiteVector(sub(add(target.positionM, offset), state.flight.positionM))
  const velocityError = finiteVector(sub(add(target.velocityMps, offsetRate), state.flight.velocityMps))
  const positionControl = tracksPosition(program)
    ? magnitudeLimit(scale(positionError, tuning.positionGain), tuning.approachSpeedMps) : zero
  const acceleration = program.kind === 'match-orientation' ? zero :
    finiteVector(sub(add(add(target.accelerationMps2, offsetAcceleration),
      scale(add(velocityError, positionControl), tuning.velocityGain)), gravity))
  const forward = dot(state.rotation.heading, acceleration) >= 0
  const correctionDirection = length(acceleration) > 0 ? normal(acceleration) : state.rotation.heading
  const wantedHeading = scale(correctionDirection, forward ? 1 : -1)
  const upProjection = sub(state.rotation.up, scale(wantedHeading, dot(state.rotation.up, wantedHeading)))
  const wantedUp = length(upProjection) > 1e-12 ? normal(upProjection) :
    normal(cross(wantedHeading, cross(state.rotation.heading, state.rotation.up)))
  const wanted = program.kind === 'match-orientation' ? target.rotation :
    { heading: wantedHeading, up: wantedUp, omega: zero }
  const rotationError = attitudeError(state.rotation, wanted)
  const desiredOmega = magnitudeLimit(add(wanted.omega, scale(rotationError, tuning.orientationGain)), rotationLimit)
  const clearance = length(sub(state.flight.positionM, target.positionM)) - target.radiusM - state.hullRadiusM
  const alignment = Math.atan2(length(cross(state.rotation.heading, wantedHeading)), dot(state.rotation.heading, wantedHeading))
  const errors = { positionM: positionError, velocityMps: velocityError, orientationRad: length(rotationError),
    angularVelocityRadS: length(sub(state.rotation.omega, wanted.omega)), clearanceM: clearance }
  const settled = program.kind === 'match-orientation'
    ? errors.orientationRad <= tuning.orientationToleranceRad && errors.angularVelocityRadS <= tuning.angularVelocityToleranceRadS
    : length(velocityError) <= tuning.velocityToleranceMps &&
      (!(tracksPosition(program)) || length(positionError) <= tuning.positionToleranceM)
  return { errors, settled, desiredOmega, forward, forceN: alignment <= tuning.alignmentRad ?
    Math.abs(dot(acceleration, state.rotation.heading)) * state.flight.massKg : 0 }
}

export function createRelativeFlight(environment: Environment, actuation: Actuation, tuning: RelativeTuning) {
  if (actuation.module.kind !== 'thruster' || ![actuation.aheadWatts, actuation.reverseWatts, actuation.rotationWatts,
    actuation.priority].every(wholeNonnegative) || !finitePositive(actuation.torqueNm) ||
    !finitePositive(actuation.maxAngularSpeedRadS) || ![
      tuning.positionGain, tuning.velocityGain, tuning.orientationGain, tuning.approachSpeedMps,
      tuning.alignmentRad, tuning.positionToleranceM, tuning.velocityToleranceMps,
      tuning.orientationToleranceRad, tuning.angularVelocityToleranceRadS,
    ].every(finitePositive) || tuning.alignmentRad >= Math.PI / 2) throw new RangeError('Invalid relative flight configuration')

  function targetFor(state: RelativeFlightState, program: RelativeProgram) {
    const { frameId, epochS } = state.flight
    const sample = environment.target(program.targetId, state.tick, epochS)
    if (!sample) return { reason: 'target-lost' as const }
    if (sample.id !== program.targetId || sample.tick !== state.tick || sample.epochS !== epochS) {
      return { reason: 'target-stale' as const }
    }
    if (sample.terminal) return { reason: 'target-lost' as const }
    const target = frameId === sample.frameId ? sample : environment.transform?.(sample, frameId)
    if (!target || target.id !== sample.id || target.tick !== sample.tick || target.epochS !== sample.epochS ||
        target.frameId !== frameId || target.radiusM !== sample.radiusM || !finitePositive(target.radiusM)) {
      return { reason: 'target-stale' as const }
    }
    if (target.terminal) return { reason: 'target-lost' as const }
    checkRotation(target.rotation)
    for (const vector of [target.positionM, target.velocityMps, target.accelerationMps2, target.angularAccelerationRadS2]) {
      finiteVector(vector)
    }
    return { target }
  }

  function step(state: RelativeFlightState, tick: number) {
    if (!wholeNonnegative(state.tick) || !wholeNonnegative(tick) || tick !== state.tick + 1 ||
        !finitePositive(state.inertiaKgM2) || !finitePositive(state.hullRadiusM)) throw new RangeError('Invalid relative flight tick or ship')
    checkRotation(state.rotation)
    const actuator = restoreModule(actuation.module, state.actuator)
    const program = state.program
    const reading = program ? targetFor(state, program) : null
    const target = reading?.target
    const clearanceRadius = target ? target.radiusM + state.hullRadiusM + (program?.clearanceM ?? 0) : 0
    const sweep: Sweeper = (from, to, start, end, path) => {
      const coastContact = environment.sweep(from, to, start, end, path)
      if (!target) return coastContact
      const elapsed = start - target.epochS
      const duration = end - start
      const center = add(add(target.positionM, scale(target.velocityMps, elapsed)),
        scale(target.accelerationMps2, 0.5 * elapsed * elapsed))
      const relativeStart = sub(from, center)
      const velocity = add(target.velocityMps, scale(target.accelerationMps2, elapsed))
      const linear = sub(path?.linear ?? sub(to, from), scale(velocity, duration))
      const quadratic = sub(path?.quadratic ?? zero, scale(target.accelerationMps2, 0.5 * duration * duration))
      const fraction = curvedSphere(relativeStart, linear, quadratic, clearanceRadius)
      return fraction !== null && (!coastContact || fraction < coastContact.fraction)
        ? { bodyId: target.id, terrainId: null, fraction } : coastContact
    }
    const driver = createFlightStepper(state.flight.frameId, environment.checkEpoch.bind(environment),
      environment.gravity.bind(environment), sweep)
    const loads = environment.electricalLoads?.(state) ?? { loads: [], generation: { maxWatts: 0, availableQ: 0 } }
    let outcome: Outcome | undefined = reading?.reason
    let errors: Errors | undefined
    let settled = false
    let signedWatts = 0, rotationalWatts = 0, angularDelta = zero
    if (program && target) {
      const input = guidance(state, program, target, tuning, driver.gravity(state.flight.positionM, state.flight.epochS),
        actuation.maxAngularSpeedRadS)
      errors = input.errors
      settled = input.settled
      if (errors.clearanceM <= program.clearanceM ||
          (tracksPosition(program) && length(program.targetLocalOffsetM) <= clearanceRadius)) {
        outcome = 'unsafe-clearance'
      } else if (settled && program.kind !== 'hold-position') outcome = 'complete'
      else {
        const rating = input.forward ? actuation.aheadWatts : actuation.reverseWatts
        const property = input.forward ? 'aheadPower' : 'reversePower'
        const maxWatts = Math.floor(rating * exactNumber(moduleFactor(actuation.module, actuator, property)))
        if (!wholeNonnegative(maxWatts)) throw new RangeError('Invalid installed thrust rating')
        signedWatts = (input.forward ? 1 : -1) * Math.min(maxWatts, Math.round(input.forceN))
        const maxDelta = actuation.torqueNm / state.inertiaKgM2 * dt
        if (!finitePositive(maxDelta)) throw new RangeError('Unrepresentable actuator torque')
        angularDelta = magnitudeLimit(sub(input.desiredOmega, state.rotation.omega), maxDelta)
        rotationalWatts = Math.min(actuation.rotationWatts,
          Math.ceil(actuation.rotationWatts * length(angularDelta) / maxDelta))
        const total = Math.abs(signedWatts) + rotationalWatts
        if (!wholeNonnegative(total)) throw new RangeError('Unrepresentable actuator power request')
        const wearLimit = moduleUseLimit(actuation.module, actuator)
        if ((input.forceN >= 0.5 && maxWatts === 0) || (length(angularDelta) > 0 && actuation.rotationWatts === 0) ||
            BigInt(total) * wearLimit[1] > wearLimit[0]) outcome = 'insufficient-capability'
      }
    }

    const wantedQ = Math.abs(signedWatts) + rotationalWatts
    let fundedQ = 0
    let power = state.power
    let flight: FlightState = state.flight
    let contact: Contact | null = null
    let rotation = state.rotation
    let module = actuator
    const thrust = signedWatts ? { direction: scale(state.rotation.heading, Math.sign(signedWatts)),
      powerW: Math.abs(signedWatts), fundedJ: Math.abs(signedWatts) * dt } : undefined
    if (program && !outcome && wantedQ > 0) {
      const allocation = allocatePowerTick(power, power.revision, [...loads.loads, {
        consumerId: program.id, eligibility: 'flight', priority: actuation.priority, watts: wantedQ, shortage: 'pause',
      }], loads.generation)
      const grant = allocation.grants.find(item => item.consumerId === program.id)!
      if (grant.fundedQ !== wantedQ) outcome = 'insufficient-energy'
      else {
        const result = driver.step(state.flight, dt, thrust)
        if (result.kind === 'advanced') {
          power = allocation.state
          fundedQ = grant.fundedQ
          flight = result.state
          module = settleModuleUse(actuation.module, actuator, { kind: 'energyQ', amount: ratio(BigInt(fundedQ)) })
          rotation = advanceAttitude(state.rotation, angularDelta, dt)
        } else outcome = result.kind === 'contact' ? 'unsafe-clearance' : 'flight-rejected'
      }
    }
    if (!fundedQ) {
      if (outcome && program) power = releaseFlight(power, power.revision, program.id).state
      power = allocatePowerTick(power, power.revision, loads.loads, loads.generation).state
      const coast = driver.step(state.flight, dt)
      if (coast.kind === 'rejected') throw new RangeError('Unrepresentable relative flight coast')
      flight = coast.state
      contact = coast.contact
      if (contact && (!outcome || outcome === 'complete')) {
        outcome = 'contact'
        if (program) power = releaseFlight(power, power.revision, program.id).state
      }
      rotation = advanceAttitude(state.rotation, zero, flight.epochS - state.flight.epochS)
    }
    return {
      state: { ...state, tick, flight, rotation, power, actuator: module, program: outcome ? null : program },
      outcome, targetId: program?.targetId, errors, settled, contact, requestedQ: wantedQ, fundedQ,
      signedWatts: fundedQ ? signedWatts : 0, rotationalWatts: fundedQ ? rotationalWatts : 0,
    }
  }

  function simulate(state: RelativeFlightState, program: RelativeProgram, budgetQ: number, horizon: number) {
    if (state.program || !validId(program.id) || typeof program.targetId !== 'string' ||
        !/^[A-Za-z0-9_.:-]{1,128}$/.test(program.targetId) ||
        !['rendezvous', 'hold-position', 'match-velocity', 'match-orientation'].includes(program.kind) ||
        !finitePositive(program.clearanceM) || !wholeNonnegative(budgetQ) || budgetQ === 0 ||
        !wholeNonnegative(horizon) || horizon === 0 || horizon > 36000) throw new RangeError('Invalid relative flight program')
    if (tracksPosition(program)) finiteVector(program.targetLocalOffsetM)
    const reservation = reserveFlight(state.power, state.power.revision, program.id, budgetQ)
    if (reservation.kind === 'rejected') return { feasible: false, outcome: 'reservation-shortage' as const,
      estimatedQ: 0, trajectory: [], initial: state }
    const initial = { ...state, power: reservation.state, program: structuredClone(program) }
    const trajectory: ReturnType<typeof step>[] = []
    let current: RelativeFlightState = initial
    let estimatedQ = 0
    for (let index = 0; index < horizon && current.program; index++) {
      const next = step(current, current.tick + 1)
      trajectory.push(next)
      estimatedQ += next.fundedQ
      current = next.state
    }
    const end = trajectory.at(-1)!
    const feasible = end.outcome === 'complete' || (!end.outcome && program.kind === 'hold-position' && end.settled)
    return { feasible, outcome: end.outcome ?? (feasible ? undefined : 'horizon-exhausted' as const),
      estimatedQ, trajectory, initial }
  }

  return {
    step,
    forecast(state: RelativeFlightState, program: RelativeProgram, budgetQ: number, horizon: number) {
      const { initial: _initial, ...preview } = simulate(state, program, budgetQ, horizon)
      return preview
    },
    admit(state: RelativeFlightState, program: RelativeProgram, budgetQ: number, horizon: number) {
      const preview = simulate(state, program, budgetQ, horizon)
      return { feasible: preview.feasible, outcome: preview.outcome, estimatedQ: preview.estimatedQ,
        state: preview.feasible ? preview.initial : state }
    },
  }
}
