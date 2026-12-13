import { createFlightKernel, type Body, type FlightState, type Source, type SourceRef } from '../../../client/src/flightPhysics/kernel.ts'
import type { PowerLedger } from '../../../client/src/flightPhysics/powerLedger.ts'
import { cross, dot, length, scale, sub } from '../../../client/src/math.ts'
import { FlightProgramAuthority, ratings, type Program, type TickReceipt } from './authority.mts'

export const publishedPlanet: Source = {
  schemaVersion: 1, id: 'orbital-qualification', revision: 1, frameId: 'fixture-inertial',
  originEpochS: 0, validFromS: 0, validThroughS: 360,
  bodies: [{
    id: 'fixture-globe', radiusM: 100, muM3PerS2: 10_000,
    centerAtEpochM: [0, 0, 0], velocityMps: [0, 0, 0], terrain: [],
  }],
}
export const planetReference: SourceRef = {
  id: 'orbital-qualification', revision: 1, frameId: 'fixture-inertial', bodyIds: ['fixture-globe'],
}

const owner = 'scout-owner'
const safetyQ = 5000
const observationTicks = 120
const minOrbitClearanceM = 20
const maxOrbitRadiusM = 300
const energyDriftLimit = 1e-5

type Mode = 'ascent' | 'capture'
type Status = 'idle' | 'active' | 'verified' | 'cancelled' | 'interrupted' | 'failed'
type Refusal = 'approval' | 'configuration' | 'departure' | 'approach' | 'funding' | 'clearance' | 'orbit' | 'source'
interface Admission {
  readonly actor: string
  readonly approved: boolean
  readonly exteriorClosed: boolean
  readonly occupantsInside: boolean
  readonly structureIntact: boolean
}
interface Stage { id: string; startTick: number; budgetQ: number; program: Program }
type Assessment =
  | { readonly kind: 'refused'; readonly reason: Refusal }
  | { readonly kind: 'admitted'; readonly durationTicks: number; readonly reserveQ: number; readonly actuatorQ: number;
      readonly minClearanceM: number; readonly orbit: OrbitEvidence; readonly trace: readonly TickReceipt[] }

interface OrbitEvidence {
  readonly periapsisM: number
  readonly apoapsisM: number
  readonly eccentricity: number
  readonly specificEnergy: number
  readonly relativeDrift: number
}

function elements(flight: FlightState, planet: Body) {
  const radius = length(flight.positionM)
  const speed = length(flight.velocityMps)
  const mu = planet.muM3PerS2
  const specificEnergy = speed ** 2 / 2 - mu / radius
  const angularMomentum = cross(flight.positionM, flight.velocityMps)
  const e = length(sub(scale(cross(flight.velocityMps, angularMomentum), 1 / mu), scale(flight.positionM, 1 / radius)))
  return { radius, specificEnergy, eccentricity: e,
    periapsisM: length(angularMomentum) ** 2 / mu / (1 + e),
    apoapsisM: specificEnergy < 0 ? -mu / (2 * specificEnergy) * (1 + e) : Infinity }
}

function obstacleEnvelope(planet: Body): number {
  // Every triangular solid is contained in the sphere through its most
  // distant vertex, including the three corresponding base vertices.
  return planet.terrain.reduce((radius, patch) => Math.max(radius, ...patch.roofM.flatMap(([x, y, z]) =>
    [Math.hypot(x, y, z), Math.hypot(x, y, patch.baseZM)])), planet.radiusM)
}

function checkOrbit(trace: readonly TickReceipt[], planet: Body): OrbitEvidence | undefined {
  if (trace.length !== observationTicks || trace.some(receipt => receipt.angularQ || receipt.linearQ)) return undefined
  const samples = trace.map(receipt => elements(receipt.flight, planet))
  const first = samples[0]!
  const requiredPeriapsis = obstacleEnvelope(planet) + minOrbitClearanceM
  const relativeDrift = Math.max(...samples.map(sample => Math.abs(sample.specificEnergy / first.specificEnergy - 1)))
  if (!samples.every(sample => sample.specificEnergy < 0 &&
      sample.periapsisM >= requiredPeriapsis && sample.apoapsisM <= maxOrbitRadiusM &&
      sample.eccentricity <= 0.18) || relativeDrift > energyDriftLimit) return undefined
  return { periapsisM: Math.min(...samples.map(s => s.periapsisM)), apoapsisM: Math.max(...samples.map(s => s.apoapsisM)),
    eccentricity: first.eccentricity, specificEnergy: first.specificEnergy, relativeDrift }
}

const burn = (mode: 'ahead' | 'reverse', ticks: number, percent = 100): Program => ({ kind: 'burn', mode, ticks, percent })
function stages(mode: Mode, start: number): Stage[] {
  if (mode === 'capture') return [{ id: 'retrograde', startTick: start, budgetQ: 27_000, program: burn('reverse', 9) }]
  return [
    { id: 'ascent', startTick: start, budgetQ: 60_000, program: burn('ahead', 10) },
    { id: 'orient', startTick: start + 10, budgetQ: 200_000, program: { kind: 'orient', direction: [0, 1, 0] } },
    { id: 'insertion', startTick: start + 1489, budgetQ: 42_000, program: burn('ahead', 7) },
    { id: 'trim', startTick: start + 1496, budgetQ: 780, program: burn('ahead', 1, 13) },
  ]
}

export class OrbitalQualification {
  private authority: FlightProgramAuthority
  private readonly kernel: ReturnType<typeof createFlightKernel>
  private readonly planet: Body
  private terminal: Status = 'idle'
  private endTick = 0
  private safetyOutcome?: { readonly reason: 'contact' | 'unverified-step' | 'orbit-unverified'; readonly bodyId?: string }
  private readonly observations: TickReceipt[] = []

  constructor(flight: FlightState, power: PowerLedger, source: Source = publishedPlanet, reference: SourceRef = planetReference) {
    this.kernel = createFlightKernel(source, reference)
    const planet = source.bodies[0]
    if (source.bodies.length !== 1 || !planet || length(planet.centerAtEpochM) !== 0 || length(planet.velocityMps) !== 0) {
      throw new RangeError('Fixture requires one stationary spherical primary')
    }
    this.planet = structuredClone(planet)
    this.authority = new FlightProgramAuthority(owner, this.kernel, { tick: 0, flight, power })
  }

  snapshot() {
    return { ...this.authority.snapshot(), status: this.terminal, safetyOutcome: structuredClone(this.safetyOutcome) }
  }

  preflight(mode: Mode, request: Admission): Assessment {
    const { assessment } = this.assess(mode, request)
    return assessment
  }

  approve(mode: Mode, request: Admission): Assessment {
    if (!request.approved) return { kind: 'refused', reason: 'approval' }
    const { assessment, staged } = this.assess(mode, request)
    if (assessment.kind === 'admitted' && staged) {
      this.endTick = staged.snapshot().tick + assessment.durationTicks
      this.authority = staged
      this.terminal = 'active'
    }
    return assessment
  }

  tick(actuatorFundingAvailable = true): TickReceipt | undefined {
    if (this.terminal === 'failed') return undefined
    const before = this.authority.snapshot()
    const nextTick = before.tick + 1
    let receipt
    try {
      receipt = this.authority.advance({ kind: 'active', tick: String(nextTick) }, {
        allowProgram: this.terminal === 'active', actuatorFundingAvailable,
      })
    } catch {
      // An unsupported source or tick has no committed motion or energy.
    }
    if (!receipt) {
      this.safetyOutcome = { reason: 'unverified-step' }
      if (this.terminal !== 'active' || !actuatorFundingAvailable) {
        try {
          const coast = this.kernel.step(before.flight, 1 / 60)
          if (coast.kind === 'contact' && coast.contact) {
            this.safetyOutcome = { reason: 'contact', bodyId: coast.contact.bodyId }
          }
        } catch { /* Missing source evidence stays unverified. */ }
      }
      this.terminal = 'failed'
      return undefined
    }
    if (this.terminal === 'active') {
      if (receipt.status === 'interrupted') this.terminal = 'interrupted'
      else {
        this.observations.push(receipt)
        if (nextTick >= this.endTick) {
          this.terminal = checkOrbit(this.observations.slice(-observationTicks), this.planet) ? 'verified' : 'failed'
          if (this.terminal === 'failed') this.safetyOutcome = { reason: 'orbit-unverified' }
        }
      }
    }
    return receipt
  }

  cancel(): boolean {
    if (this.terminal !== 'active' && this.terminal !== 'interrupted') return false
    for (const entry of this.authority.snapshot().queue) {
      const expectedRevision = this.authority.snapshot().revision
      const result = this.authority.dispatch({ actor: owner, requestId: 'cancel-' + entry.id, expectedRevision,
        intent: { kind: 'cancel', programId: entry.id },
      })
      if (result.kind !== 'accepted') throw new Error('Fixture could not settle cancellation')
    }
    this.terminal = 'cancelled'
    return true
  }

  private assess(mode: Mode, request: Admission): { assessment: Assessment; staged?: FlightProgramAuthority } {
    const refuse = (reason: Refusal) => ({ assessment: { kind: 'refused', reason } as const })
    if (this.terminal !== 'idle' || request.actor !== owner) return refuse('approval')
    if (!request.exteriorClosed || !request.occupantsInside || !request.structureIntact) return refuse('configuration')
    const state = this.authority.snapshot(), flight = state.flight
    const { radius, specificEnergy } = elements(flight, this.planet)
    if (mode === 'ascent') {
      const gap = radius - this.planet.radiusM
      if (gap < 0.01 || gap > 0.04 || flight.positionM[0] !== radius || length(flight.velocityMps) > 0.01 ||
          ratings.ahead / flight.massKg <= this.planet.muM3PerS2 / radius ** 2) return refuse('departure')
    } else {
      const speed = length(flight.velocityMps)
      const deceleration = ratings.reverse / flight.massKg - this.planet.muM3PerS2 / radius ** 2
      const circular = Math.sqrt(this.planet.muM3PerS2 / radius)
      if (radius < 165 || radius > 200 || specificEnergy < 0 || !(deceleration > 0) ||
          (speed ** 2 - circular ** 2) / (2 * deceleration) > 12 ||
          dot(state.rotation.heading, flight.velocityMps) <= 0) return refuse('approach')
    }
    const queue = stages(mode, state.tick + 1)
    const reserveQ = queue.reduce((sum, stage) => sum + stage.budgetQ, 0)
    if (state.power.safetyQ < safetyQ || state.power.safetyTargetQ < safetyQ || state.power.freeQ < reserveQ) {
      return refuse('funding')
    }
    const staged = FlightProgramAuthority.resumeVerified(owner, this.kernel, state)
    for (const { id, program, startTick, budgetQ } of queue) {
      const result = staged.dispatch({ actor: owner, requestId: id, expectedRevision: staged.snapshot().revision,
        intent: { kind: 'enqueue', startTick, budgetQ, program },
      })
      if (result.kind !== 'accepted') return refuse('funding')
    }
    const lastStage = queue.at(-1)!
    const horizon = lastStage.startTick - state.tick + observationTicks + 60
    let forecast
    try { forecast = staged.preview(horizon) } catch { return refuse('source') }
    const last = forecast.findIndex(receipt => receipt.programId === lastStage.id && receipt.status === 'completed')
    if (last < 0) return refuse(forecast.some(receipt => receipt.status === 'interrupted') ? 'funding' : 'clearance')
    const trace = forecast.slice(0, last + 1 + observationTicks)
    const orbit = checkOrbit(trace.slice(last + 1), this.planet)
    if (!orbit) return refuse(trace.length < last + 1 + observationTicks ? 'clearance' : 'orbit')
    return { staged, assessment: { kind: 'admitted', durationTicks: trace.length, reserveQ, orbit,
      minClearanceM: Math.min(radius, ...trace.map(receipt => length(receipt.flight.positionM))) - this.planet.radiusM,
      actuatorQ: trace.reduce((total, receipt) => total + receipt.angularQ + receipt.linearQ, 0), trace } }
  }
}
