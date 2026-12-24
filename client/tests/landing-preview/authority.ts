import { createFlightKernel, type FlightState } from '../../src/flightPhysics/kernel.ts'
import { allocatePowerTick, releaseFlight, reserveFlight, type PowerLedger } from '../../src/flightPhysics/powerLedger.ts'
import { cross, dot, length, normal, rotateVector, scale, sub, type Vec3 } from '../../src/math.ts'
import { SURFACE_SHELL_MARGIN_M } from '../../src/surfaceCell.ts'
import type { SiteSelection } from '../../src/worldView/navigation.ts'
import { expected, north, pad, radius, source, spinRadPerS } from './publication.ts'

const dt = 1 / 60
const ship = 'landing-scout'
const waitTicks = 60
const brakeStart = 1130
const brakeTicks = 13
const reserveQ = 2 * 2550 + brakeTicks * 6000
const maxTicks = 1400
const maxSpeed = .75
const halfCraftM = 2

export interface SiteConditions {
  readonly slopeDegrees: number
  readonly obstruction: boolean
  readonly liquid: boolean
  readonly widthM: number
  readonly depthM: number
}
const surveyed: SiteConditions = { slopeDegrees: 0, obstruction: false, liquid: false, widthM: 12, depthM: 10 }

interface Approach {
  readonly frameId: string
  readonly radialM: Vec3
  readonly localM: readonly [number, number]
  readonly relativeMps: number
  readonly verticalMps: number
}

interface Handoff {
  readonly id: string
  readonly site: SiteSelection
  readonly spawn: { readonly id: string; readonly localM: readonly [number, number] }
  readonly approach: Approach
}

interface LandingState {
  readonly tick: number
  readonly flight: FlightState
  readonly power: PowerLedger
  readonly phase: 'orbit' | 'approach' | 'cancelled' | 'blackout' | 'failed' | 'landed'
  readonly spentQ: number
  readonly releasedQ: number
  readonly selectedSite?: SiteSelection
  readonly handoff?: Handoff
  readonly failure?: string
}
type Refusal = 'site' | 'slope' | 'obstruction' | 'liquid' | 'footprint' | 'orbit' | 'funding' | 'approach' | 'approval'
export type Forecast =
  | { readonly kind: 'refused'; readonly reason: Refusal }
  | { readonly kind: 'ready'; readonly durationS: number; readonly reserveQ: number; readonly spentQ: number;
      readonly touchdown: Approach; readonly trace: readonly Vec3[] }

const orbitalSpeed = Math.sqrt(40_000 / 120)
const phase = -orbitalSpeed / 120
export const startingFlight: FlightState = { frameId: expected.frameId, epochS: 0, massKg: 100,
  positionM: [120 * Math.sin(phase), 0, 120 * Math.cos(phase)],
  velocityMps: [orbitalSpeed * Math.cos(phase), 0, -orbitalSpeed * Math.sin(phase)] }
export const startingPower: PowerLedger = {
  version: 1, revision: 0, capacityQ: 100_000, freeQ: 93_000, safetyTargetQ: 5000, safetyQ: 5000, reservations: [],
}

function matches(site: SiteSelection): boolean {
  return site?.siteId === pad.siteId && site.reference?.bodyId === pad.reference.bodyId &&
    site.reference.version === pad.reference.version && site.reference.digest === pad.reference.digest &&
    Array.isArray(site.radialM) && site.radialM.length === 3 && site.radialM.every((m, axis) => m === pad.radialM[axis])
}

function landingFrame(flight: FlightState): Approach {
  const radians = flight.epochS * spinRadPerS
  const up = normal(pad.radialM), east = normal(cross(north, up))
  const fixedGround = rotateVector(flight.positionM, north, -radians)
  const offset = sub(fixedGround, scale(up, radius))
  const relative = sub(flight.velocityMps, cross(scale(north, spinRadPerS), flight.positionM))
  const radialM = scale(normal(fixedGround), radius + SURFACE_SHELL_MARGIN_M)
  return { frameId: pad.siteId + ':tangent:v1', radialM, localM: [dot(offset, east), dot(offset, north)],
    relativeMps: length(relative), verticalMps: dot(relative, normal(flight.positionM)) }
}

function boundOrbit(flight: FlightState): boolean {
  const r = length(flight.positionM), mu = 40_000
  const energy = length(flight.velocityMps) ** 2 / 2 - mu / r
  const h = cross(flight.positionM, flight.velocityMps)
  const eccentricity = length(sub(scale(cross(flight.velocityMps, h), 1 / mu), normal(flight.positionM)))
  const periapsis = length(h) ** 2 / (mu * (1 + eccentricity))
  return energy < 0 && periapsis > radius + 10 && length(h) > 0
}

const zeroGeneration = { maxWatts: 0, availableQ: 0 }

export class LandingAuthority {
  private state: LandingState
  private readonly kernel: ReturnType<typeof createFlightKernel>
  private readonly survey: SiteConditions
  constructor(flight = startingFlight, power = startingPower, survey = surveyed) {
    this.kernel = createFlightKernel(source, expected)
    this.survey = structuredClone(survey)
    this.state = { flight: structuredClone(flight), power: structuredClone(power), tick: 0, phase: 'orbit', spentQ: 0, releasedQ: 0 }
  }

  snapshot() { return structuredClone(this.state) }

  forecast(site: SiteSelection): Forecast {
    return structuredClone(this.assess(site).forecast)
  }

  approve(site: SiteSelection, approved: boolean): Forecast {
    if (!approved) return { kind: 'refused', reason: 'approval' }
    const { forecast, staged } = this.assess(site)
    if (forecast.kind === 'ready' && staged) this.state = staged
    return structuredClone(forecast)
  }

  cancel(): boolean {
    if (this.state.phase !== 'approach') return false
    const released = releaseFlight(this.state.power, this.state.power.revision, ship)
    this.state = { ...this.state, phase: 'cancelled', power: released.state,
      releasedQ: this.state.releasedQ + (released.kind === 'accepted' ? released.releasedQ : 0) }
    return true
  }

  tick(funding = true) {
    this.state = this.transition(this.state, funding)
    return this.snapshot()
  }

  private assess(site: SiteSelection): { forecast: Forecast; staged?: LandingState } {
    const refuse = (reason: Refusal) => ({ forecast: { kind: 'refused', reason } as const })
    if (!matches(site)) return refuse('site')
    if (!Number.isFinite(this.survey.slopeDegrees) || this.survey.slopeDegrees < 0 || this.survey.slopeDegrees > 8) return refuse('slope')
    if (this.survey.obstruction) return refuse('obstruction')
    if (this.survey.liquid) return refuse('liquid')
    if (![this.survey.widthM, this.survey.depthM].every(m => Number.isFinite(m) && m >= halfCraftM * 2 + 2)) return refuse('footprint')
    if (this.state.phase !== 'orbit' || !boundOrbit(this.state.flight)) return refuse('orbit')
    if (this.state.power.safetyTargetQ < 5000) return refuse('funding')
    const reservation = reserveFlight(this.state.power, this.state.power.revision, ship, reserveQ)
    if (reservation.kind !== 'accepted') return refuse('funding')
    const staged = { ...this.state, phase: 'approach' as const, power: reservation.state, selectedSite: pad }
    let simulation: LandingState = staged
    const trace: Vec3[] = [simulation.flight.positionM]
    while (simulation.phase === 'approach' && simulation.tick < maxTicks) {
      simulation = this.transition(simulation, true)
      if (simulation.tick % 12 === 0 || simulation.handoff) trace.push(simulation.flight.positionM)
    }
    if (!simulation.handoff) return refuse('approach')
    return { staged, forecast: { kind: 'ready', durationS: simulation.flight.epochS - staged.flight.epochS,
      reserveQ, spentQ: simulation.spentQ - staged.spentQ, trace, touchdown: simulation.handoff.approach } }
  }

  private transition(before: LandingState, funding: boolean): LandingState {
    if (before.phase === 'landed' || before.phase === 'failed' || before.phase === 'orbit') return before
    const tick = before.tick
    if (tick >= maxTicks) return { ...before, phase: 'failed', failure: 'fixture-horizon' }
    const scheduledW = before.phase === 'approach'
      ? tick >= waitTicks && tick < waitTicks + 2 ? 2550 : tick >= brakeStart && tick < brakeStart + brakeTicks ? 6000 : 0
      : 0
    const allocated = allocatePowerTick(before.power, before.power.revision,
      funding && scheduledW ? [{ consumerId: ship, eligibility: 'flight', priority: 0, watts: scheduledW, shortage: 'pause' }] : [],
      zeroGeneration)
    const lost = (before.phase === 'approach' && !funding) || scheduledW > allocated.spentQ
    const paidW = allocated.spentQ
    let motion
    try {
      motion = this.kernel.step(before.flight, dt, paidW ? {
        direction: scheduledW === 2550 ? [-1, 0, 0] : [1, 0, 0], powerW: paidW, fundedJ: paidW * dt,
      } : undefined)
    } catch {
      return { ...before, phase: 'failed', failure: 'unverified-source' }
    }
    if (motion.kind === 'rejected' || motion.kind === 'contact' && paidW) {
      // The fixture's qualified route ends both burns before contact.
      // Fractional powered-contact settlement belongs to another contract.
      return { ...before, phase: 'failed', failure: 'unsettled-step' }
    }

    const next: LandingState = { ...before, flight: motion.state, tick: tick + 1, power: allocated.state,
      phase: lost ? 'blackout' : before.phase, spentQ: before.spentQ + paidW }
    if (motion.kind !== 'contact') return next
    const approach = landingFrame(motion.state)
    const onPad = Math.abs(approach.localM[0]) <= this.survey.widthM / 2 - halfCraftM &&
      Math.abs(approach.localM[1]) <= this.survey.depthM / 2 - halfCraftM &&
      dot(normal(approach.radialM), normal(pad.radialM)) > 0
    if (next.phase !== 'approach' || !motion.contact || motion.contact.bodyId !== pad.reference.bodyId ||
        motion.contact.terrainId !== null || !onPad || approach.relativeMps > maxSpeed || approach.verticalMps > 0) {
      return { ...next, phase: 'failed', failure: 'unsafe-contact' }
    }
    const released = releaseFlight(next.power, next.power.revision, ship)
    const [east, north] = approach.localM
    // Choose the aisle towards the pad center from the landed hull.
    const spawn = { id: 'scout-pilot:' + pad.siteId,
      localM: [east + (east > 0 ? -2.7 : 2.7), north + (north > 0 ? -.9 : .9)] as const }
    return { ...next, phase: 'landed', power: released.state,
      releasedQ: next.releasedQ + (released.kind === 'accepted' ? released.releasedQ : 0),
      handoff: { id: 'touchdown:' + pad.siteId, site: pad, spawn, approach } }
  }
}
