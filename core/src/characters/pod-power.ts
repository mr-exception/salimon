import { allocatePowerTick, validatePowerLedger, type Generation, type PowerLedger, type PowerRequest } from '../power/powerLedger.ts'

export const POD_TICK_HZ = 60
export const TEN_DAY_TICKS = 10 * 24 * 60 * 60 * POD_TICK_HZ

export interface PodRating {
  readonly watts: number
  readonly wearPerTick: number
  readonly maximumDurability: number
  readonly priority: number
}

export interface PodPowerState {
  readonly version: 1
  readonly podId: string
  readonly rating: PodRating
  readonly durability: number
  readonly operational: boolean
  readonly failure?: PodFailure
}

export interface PodFailure {
  readonly podId: string
  readonly runId: string
  readonly tick: string
  readonly cause: 'power' | 'wear'
}

interface Occupant {
  readonly runId: string
  readonly presence: 'online' | 'offline'
}

export interface PodLoad {
  readonly pod: PodPowerState
  readonly occupant: Occupant | null
}

type Grant = ReturnType<typeof allocatePowerTick>['grants'][number]
const whole = (value: number) => Number.isSafeInteger(value) && value >= 0
const validTick = (tick: string) => typeof tick === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(tick)

export function validatePodPower(pod: PodPowerState) {
  const { rating, failure } = pod
  if (pod.version !== 1 || typeof pod.podId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(pod.podId) ||
      ![rating.watts, rating.wearPerTick, rating.maximumDurability].every(value => whole(value) && value > 0) ||
      !whole(rating.priority) || !whole(pod.durability) || pod.durability > rating.maximumDurability ||
      typeof pod.operational !== 'boolean' || (pod.operational && pod.durability === 0) ||
      (failure && (failure.podId !== pod.podId || !failure.runId || !validTick(failure.tick) ||
        (failure.cause !== 'power' && failure.cause !== 'wear')))) throw Error('Invalid pod power state')
}

export function startPodPower(podId: string, rating: PodRating): PodPowerState {
  const pod: PodPowerState = { version: 1, podId, rating: { ...rating }, durability: rating.maximumDurability, operational: true }
  validatePodPower(pod)
  return pod
}

/** Composing owner authorizes and pays for repairs; upgrades preserve remaining durability. */
export function servicePodPower(pod: PodPowerState, rating: PodRating, repair: number): PodPowerState {
  validatePodPower(pod)
  if (!whole(repair) || repair > rating.maximumDurability - pod.durability) throw Error('Invalid pod repair')
  const result = { ...pod, rating: { ...rating }, durability: pod.durability + repair,
    operational: pod.operational && rating.watts === pod.rating.watts }
  validatePodPower(result)
  return result
}

export const podLoadId = (id: string) => 'stasis-pod-' + id

export function podPowerRequests(loads: readonly PodLoad[]): PowerRequest[] {
  const seen = new Set<string>()
  const occupants = new Set<string>()
  return loads.flatMap(({ pod, occupant }): PowerRequest[] => {
    validatePodPower(pod)
    if (seen.has(pod.podId)) throw Error('Duplicate pod load')
    seen.add(pod.podId)
    if (!occupant) return []
    if (!occupant.runId || occupants.has(occupant.runId) || !['online', 'offline'].includes(occupant.presence)) {
      throw Error('Invalid or duplicate pod occupant')
    }
    occupants.add(occupant.runId)
    if (!pod.durability || pod.failure?.runId === occupant.runId) return []
    return [{ consumerId: podLoadId(pod.podId), eligibility: 'life-support', priority: pod.rating.priority,
      watts: pod.rating.watts, shortage: 'degrade' }]
  })
}

function applyGrants(loads: readonly PodLoad[], grants: readonly Grant[], tick: string, remainingEligibleQ: number) {
  const byId = new Map(grants.map(grant => [grant.consumerId, grant]))
  return loads.map(load => {
    const { pod, occupant } = load
    if (!occupant) {
      // Readiness for entry is a check against remaining charge, with no idle draw or wear.
      const operational = pod.durability > 0 && remainingEligibleQ >= pod.rating.watts
      return { load: { occupant, pod: { ...pod, operational } }, fundedQ: 0 }
    }
    const previousFailure = pod.failure?.runId === occupant.runId ? pod.failure : undefined
    const grant = byId.get(podLoadId(pod.podId))
    const fundedQ = grant?.fundedQ ?? 0
    const funded = fundedQ === pod.rating.watts
    const durability = funded ? Math.max(0, pod.durability - pod.rating.wearPerTick) : pod.durability
    const operational = !previousFailure && funded && durability > 0
    const failure: PodFailure | undefined = !operational && !previousFailure && occupant.presence === 'offline' ? {
      podId: pod.podId, runId: occupant.runId, tick, cause: durability ? 'power' : 'wear',
    } : undefined
    return { fundedQ, failure, load: { occupant, pod: { ...pod, durability, operational,
      ...((previousFailure ?? failure) && { failure: previousFailure ?? failure }) } } }
  })
}

/** Candidate settlement for the owner's existing ship tick. Persist ledger, outcomes and clock together. */
export function settlePodPowerTick(power: PowerLedger, loads: readonly PodLoad[], other: readonly PowerRequest[],
  generation: Generation, clock: { readonly previous: string; readonly tick: string } | null) {
  if (clock === null) return { kind: 'paused' as const, power, loads }
  if (!validTick(clock.previous) || !validTick(clock.tick) || BigInt(clock.tick) !== BigInt(clock.previous) + 1n) {
    throw Error('Nonconsecutive pod settlement tick')
  }
  if (other.some(request => request.consumerId.startsWith('stasis-pod-'))) throw Error('Reserved pod consumer ID')
  const requests = podPowerRequests(loads)
  const allocation = allocatePowerTick(power, power.revision, [...other, ...requests], generation)
  const { freeQ, safetyQ } = allocation.state
  return { kind: 'settled' as const, allocation, outcomes: applyGrants(loads, allocation.grants, clock.tick, freeQ + safetyQ) }
}

export interface PodForecastPhase {
  readonly ticks: number
  readonly other: readonly PowerRequest[]
}

const noGeneration = { maxWatts: 0, availableQ: 0 }

function ticksInBalance(balance: number, debit: number) {
  return debit ? Math.floor(balance / debit) : Number.MAX_SAFE_INTEGER
}

/**
 * Conservative forecast from stored charge only. Phases describe known active/scheduled loads;
 * gaps, future generation and load changes beyond the supplied horizon remain uncertain.
 */
export function forecastPodSurvival(opening: PowerLedger, loads: readonly PodLoad[], targetPodId: string,
  phases: readonly PodForecastPhase[], warningReserveQ: number) {
  validatePowerLedger(opening)
  if (!whole(warningReserveQ)) throw Error('Invalid forecast warning threshold')
  const target = loads.findIndex(load => load.pod.podId === targetPodId && load.occupant)
  if (target < 0) throw Error('Forecast requires an occupied target pod')
  if (phases.some(phase => !whole(phase.ticks) || !phase.ticks) ||
      !whole(phases.reduce((sum, phase) => sum + phase.ticks, opening.revision))) throw Error('Invalid forecast horizon')
  let power = opening, elapsed = 0, lowestReserveQ = opening.safetyQ
  let current = loads.map((load, index) => index === target && load.occupant
    ? { ...load, occupant: { ...load.occupant, presence: 'offline' as const } } : load)
  for (const phase of phases) {
    let remaining = phase.ticks
    while (remaining > 0) {
      const step = settlePodPowerTick(power, current, phase.other, noGeneration,
        { previous: String(elapsed), tick: String(elapsed + 1) })
      if (step.kind !== 'settled') throw Error('Forecast did not advance')
      const outcome = step.outcomes[target]!
      if (!outcome.load.pod.operational) {
        lowestReserveQ = Math.min(lowestReserveQ, step.allocation.state.safetyQ)
        return { survivedTicks: elapsed, firstFailureTick: elapsed + 1, cause: outcome.failure?.cause ?? outcome.load.pod.failure!.cause,
          uncertain: false, lowReserve: lowestReserveQ <= warningReserveQ, lowestReserveQ }
      }
      // With no generation, the grant order and branch decisions stay constant until a bucket
      // cannot fund the same exact debit or an occupied pod reaches its wear boundary.
      const next = step.allocation.state
      const freeDebit = power.freeQ - next.freeQ, safetyDebit = power.safetyQ - next.safetyQ
      let batch = Math.min(remaining, ticksInBalance(power.freeQ, freeDebit), ticksInBalance(power.safetyQ, safetyDebit))
      const reservations = power.reservations.map((entry, index) => {
        const debit = entry.remainingQ - next.reservations[index]!.remainingQ
        batch = Math.min(batch, ticksInBalance(entry.remainingQ, debit))
        return { entry, debit }
      })
      for (let index = 0; index < current.length; index++) {
        const before = current[index]!.pod
        const after = step.outcomes[index]!
        if (after.failure || after.load.pod.durability === 0 && before.durability > 0) batch = 1
        const wear = before.durability - after.load.pod.durability
        if (wear) batch = Math.min(batch, Math.max(1, ticksInBalance(before.durability - 1, wear)))
      }
      power = { ...next, revision: power.revision + batch, freeQ: power.freeQ - freeDebit * batch,
        safetyQ: power.safetyQ - safetyDebit * batch,
        reservations: reservations.map(({ entry, debit }) => ({ ...entry, remainingQ: entry.remainingQ - debit * batch })) }
      current = step.outcomes.map(({ load }, index) => {
        const before = current[index]!.pod.durability
        return { ...load, pod: { ...load.pod, durability: before - (before - load.pod.durability) * batch } }
      })
      lowestReserveQ = Math.min(lowestReserveQ, power.safetyQ)
      elapsed += batch
      remaining -= batch
    }
  }
  return { survivedTicks: elapsed, firstFailureTick: null, cause: null, uncertain: true,
    lowReserve: lowestReserveQ <= warningReserveQ, lowestReserveQ }
}
