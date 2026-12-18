import { createFlightKernel, type FlightState, type Source, type SourceRef } from './flightPhysics/kernel.ts'
import { add, cross, dot, length, normal, scale, sub, type Vec3 } from './math.ts'
import { dt, applyRotation, brakeRotation, coastRotation, rotateToward, turnAction, type Turn } from './flightPhysics/rotation.ts'
import { allocatePowerTick, type PowerRequest } from './flightPhysics/powerLedger.ts'
import { cancelScheduledJump, type JumpNavigation } from './jumpNavigation.ts'
import type { JumpEnvironment } from './jumpDrive.ts'
import { moduleUseLimit, settleModuleUse, type ModuleDefinition, type ModuleState } from './moduleProgression.ts'
import { appendShipEvents, journalNavigation, type ShipEvent, type ShipJournal } from './shipJournal.ts'
import { ratio } from './exact.ts'

export interface EmergencyPolicy {
  readonly ownerId: string
  readonly recovery: 'none' | 'brake' | 'orbit'
  readonly allowProtected: boolean
  readonly cancelDependentJumps: boolean
  readonly sendDistress: boolean
}
interface Work { readonly alertId: string; readonly turn?: Turn }
export interface OfflineShip {
  readonly navigation: JumpNavigation
  readonly flight: FlightState
  readonly thruster: ModuleState
  readonly policy: EmergencyPolicy | null
  readonly journal: ShipJournal
  readonly active: Work | null
  readonly contacted: boolean
}
interface EmergencyPulse {
  readonly tick: number
  readonly offline: boolean
  readonly known: ReadonlySet<string>
  readonly environment: JumpEnvironment
  readonly alert?: { readonly id: string; readonly dependentJumps: readonly string[] }
}
interface RecoveryProfile {
  readonly maximumThrustW: number
  readonly distressW: number
  readonly minimumOrbitClearanceM: number
  readonly maximumOrbitRadiusM: number
  readonly velocityToleranceMps: number
  readonly thruster: ModuleDefinition
}

const statusId = (alert: string) => `offline-end:${alert}`
const unsigned = (value: number) => Number.isSafeInteger(value) && value >= 0
const watts = (value: number) => unsigned(value) && value > 0

export function configureEmergency(ship: OfflineShip, actor: string, policy: Omit<EmergencyPolicy, 'ownerId'>): OfflineShip {
  if (!actor || actor !== ship.navigation.jump.ownerId) throw Error('Emergency policy requires the ship owner')
  if (!['none', 'brake', 'orbit'].includes(policy.recovery) ||
      ![policy.allowProtected, policy.cancelDependentJumps, policy.sendDistress].every(flag => typeof flag === 'boolean')) throw Error('Invalid emergency recovery policy')
  return { ...ship, policy: { ...policy, ownerId: actor } }
}

export function createEmergencyDriver(input: Source, expected: SourceRef, profile: RecoveryProfile) {
  const source = structuredClone(input)
  const kernel = createFlightKernel(source, expected)
  const limits = structuredClone(profile)
  if (!watts(limits.maximumThrustW) || !watts(limits.distressW) || limits.thruster.kind !== 'thruster' ||
      ![limits.minimumOrbitClearanceM, limits.maximumOrbitRadiusM, limits.velocityToleranceMps].every(n => Number.isFinite(n) && n > 0)) {
    throw Error('Invalid emergency qualification profile')
  }
  const primary = source.bodies.length === 1 ? source.bodies[0] : undefined
  const minOrbit = primary ? primary.terrain.reduce((radius, patch) => Math.max(radius, ...patch.roofM.flatMap(([x, y, z]) =>
    [Math.hypot(x, y, z), Math.hypot(x, y, patch.baseZM)])), primary.radiusM) + limits.minimumOrbitClearanceM : Infinity

  function orbit(flight: FlightState) {
    if (!primary) return undefined
    const centre = add(primary.centerAtEpochM, scale(primary.velocityMps, flight.epochS - source.originEpochS))
    const r = sub(flight.positionM, centre), distance = length(r)
    if (distance < minOrbit || distance > limits.maximumOrbitRadiusM) return undefined
    const radial = normal(r), velocity = sub(flight.velocityMps, primary.velocityMps)
    const tangent = sub(velocity, scale(radial, dot(velocity, radial)))
    if (length(tangent) <= limits.velocityToleranceMps) return undefined
    const mu = primary.muM3PerS2
    const target = add(primary.velocityMps, scale(normal(tangent), Math.sqrt(mu / distance)))
    const h = cross(r, velocity), specificEnergy = length(velocity) ** 2 / 2 - mu / distance
    const e = length(sub(scale(cross(velocity, h), 1 / mu), radial))
    const p = length(h) ** 2 / mu
    const qualified = specificEnergy < 0 && e < 1 && p / (1 + e) >= minOrbit && p / (1 - e) <= limits.maximumOrbitRadiusM
    return { target, qualified }
  }

  function advance(opening: OfflineShip, pulse: EmergencyPulse): OfflineShip {
    const { policy, flight } = opening
    let navigation = opening.navigation
    if (!unsigned(pulse.tick) || pulse.tick !== navigation.tick + 1 || opening.contacted) throw Error('Unverified emergency tick')
    if (flight.positionM.some((n, i) => n !== navigation.jump.position[i]) || flight.velocityMps.some((n, i) => n !== navigation.jump.velocity[i]) ||
        flight.massKg !== navigation.jump.massKg || navigation.rotation.heading.some((n, i) => n !== navigation.jump.forward[i])) {
      throw Error('Flight and navigation custody disagree')
    }
    const events: ShipEvent[] = []
    const event = (id: string, kind: 'offline' | 'distress' | 'emergency', result: string, chargeQ = 0) =>
      events.push({ id, tick: pulse.tick, kind, result, chargeQ })
    let work = opening.active
    const admitted = pulse.offline && policy?.ownerId === navigation.jump.ownerId
    const end = (reason: string) => {
      if (work) event(statusId(work.alertId), 'offline', reason)
      work = null
    }
    if (work && !admitted) end('authority-ended')
    const alert = pulse.alert
    if (!work && admitted && alert && !opening.journal.events.some(item => item.id === statusId(alert.id))) {
      if (!/^[A-Za-z0-9_-]{1,96}$/.test(alert.id)) throw Error('Invalid emergency alert')
      work = { alertId: alert.id }
      event(`offline-start:${alert.id}`, 'offline', 'policy-activated')
      if (policy.cancelDependentJumps) for (const id of alert.dependentJumps) {
        const candidate = cancelScheduledJump(navigation, policy.ownerId, id, pulse.environment)
        if (candidate !== navigation) event(`offline-cancel:${id}`, 'offline', 'dependent-jump-cancelled')
        navigation = candidate
      }
    }
    if (navigation.jump.pending) throw Error('Emergency motion requires the staging transaction to settle or cancel')

    const activeId = work?.alertId
    const distress = activeId && policy?.sendDistress && !opening.journal.events.some(item => item.id === `distress:${activeId}`)
    const capture = work && policy?.recovery === 'orbit' ? orbit(flight) : undefined
    const target: Vec3 | undefined = work && policy?.recovery === 'brake' ? [0, 0, 0] : capture?.target
    const error = target ? sub(target, flight.velocityMps) : undefined
    const arrived = capture?.qualified || (error && length(error) <= limits.velocityToleranceMps && policy?.recovery === 'brake')
    const rotation = navigation.rotation
    const direction = error ? normal(error) : undefined
    const turning = direction && !arrived && work ? work.turn ?? (length(rotation.omega) === 0 ? rotateToward(rotation, direction) : undefined) : undefined
    const angular = direction && !arrived ? (turning ? turnAction(turning) : brakeRotation(rotation)) : undefined
    const [wearNumerator, wearDenominator] = moduleUseLimit(limits.thruster, opening.thruster)
    const thrustW = error && !arrived && !angular ? Math.min(limits.maximumThrustW,
      Number(wearNumerator / wearDenominator), Math.floor(length(error) * flight.massKg / dt)) : 0
    const requestW = angular?.watts ?? thrustW
    const requests: PowerRequest[] = []
    if (requestW) requests.push({ consumerId: 'offline-actuator', eligibility: policy?.allowProtected ? 'emergency' : 'ordinary',
      priority: 0, watts: requestW, shortage: 'pause' })
    if (distress) requests.push({ consumerId: 'offline-distress', eligibility: 'ordinary', priority: 1, watts: limits.distressW, shortage: 'pause' })
    const allocate = (selected: readonly PowerRequest[]) => allocatePowerTick(navigation.jump.power, navigation.jump.power.revision,
      selected, { maxWatts: 0, availableQ: 0 })
    let power = allocate(requests)
    const paid = (id: string) => power.grants.find(grant => grant.consumerId === id)?.fundedQ ?? 0
    let used = paid('offline-actuator')
    let motion = kernel.step(flight, dt, used && thrustW ? { direction: rotation.heading, powerW: thrustW, fundedJ: thrustW * dt } : undefined)
    if (motion.kind !== 'advanced' && used) {
      // Reject the unsafe powered candidate, then evaluate the unpowered coast with the same clock tick.
      power = allocate(requests.filter(request => request.consumerId !== 'offline-actuator'))
      motion = kernel.step(flight, dt)
      used = 0
    }
    if (motion.kind === 'rejected') throw Error('Emergency motion outside verified physics range')
    const nextRotation = angular && used ? applyRotation(rotation, angular) : coastRotation(rotation)
    const thruster = used && thrustW ? settleModuleUse(limits.thruster, opening.thruster, { kind: 'energyQ', amount: ratio(BigInt(used)) }) : opening.thruster
    if (activeId && used) {
      event(`emergency:${activeId}:${pulse.tick}`, 'emergency', angular ? 'alignment' : 'thrust', used)
      if (thruster.durability && thruster.durability !== opening.thruster.durability) events.push({ id: `emergency-wear:${pulse.tick}`,
        tick: pulse.tick, kind: 'wear', moduleId: thruster.id, remaining: thruster.durability })
    }
    if (distress && paid('offline-distress')) event(`distress:${activeId}`, 'distress', 'funded-signal', paid('offline-distress'))
    if (motion.kind === 'contact') end('contact')
    else if (arrived) end(capture?.qualified ? 'orbit-verified' : 'braking-complete')
    else if (work && (!requestW || !used)) end(requestW ? 'power-shortfall' : 'no-safe-funded-maneuver')
    if (work && turning && used) work = { alertId: work.alertId,
      turn: turning.step + 1 < 2 * turning.halfTicks ? { ...turning, step: turning.step + 1 } : undefined }
    const journal = appendShipEvents(journalNavigation(opening.journal, opening.navigation, { ...navigation, tick: pulse.tick }, pulse.known), events, pulse.known)
    return { ...opening, navigation: { ...navigation, tick: pulse.tick, rotation: nextRotation,
      jump: { ...navigation.jump, power: power.state, position: motion.state.positionM, velocity: motion.state.velocityMps, forward: nextRotation.heading } },
    flight: motion.state, thruster, journal, active: work, contacted: motion.kind === 'contact' }
  }
  return { advance }
}
