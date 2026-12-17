// One quantum is 1/60 J. In a 60 Hz tick, integer watts equal requested quanta.
export interface FlightReservation {
  readonly consumerId: string
  readonly remainingQ: number
}

export interface PowerLedger {
  readonly version: 1
  readonly revision: number
  readonly capacityQ: number
  readonly safetyTargetQ: number
  readonly freeQ: number
  readonly safetyQ: number
  readonly reservations: readonly FlightReservation[]
}

export interface PowerRequest {
  readonly consumerId: string
  // Authority resolves eligibility before constructing a request.
  readonly eligibility: 'critical' | 'life-support' | 'emergency' | 'flight' | 'ordinary'
  readonly priority: number
  readonly watts: number
  readonly shortage: 'degrade' | 'pause'
}

export interface Generation {
  readonly maxWatts: number
  readonly availableQ: number
}

const eligibility = ['critical', 'life-support', 'emergency', 'flight', 'ordinary']
const integer = (value: number) => Number.isSafeInteger(value) && value >= 0
const validId = (id: string) => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)
const idOrder = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const isCritical = (request: PowerRequest) =>
  request.eligibility === 'critical' || request.eligibility === 'life-support'

export function validatePowerLedger(state: PowerLedger): number {
  if (state.version !== 1 || ![state.revision, state.capacityQ, state.safetyTargetQ, state.freeQ, state.safetyQ].every(integer) ||
      state.safetyTargetQ > state.capacityQ || state.safetyQ > state.safetyTargetQ ||
      state.freeQ > state.capacityQ - state.safetyQ || !Array.isArray(state.reservations)) {
    throw new RangeError('Invalid power ledger')
  }
  const ids = new Set<string>()
  let storedQ = state.freeQ + state.safetyQ
  for (const reservation of state.reservations) {
    if (!validId(reservation.consumerId) || ids.has(reservation.consumerId) ||
        !integer(reservation.remainingQ) || reservation.remainingQ > state.capacityQ - storedQ) {
      throw new RangeError('Invalid flight reservation in ledger')
    }
    ids.add(reservation.consumerId)
    storedQ += reservation.remainingQ
  }
  return storedQ
}

function nextRevision(state: PowerLedger, expectedRevision: number): number {
  if (state.revision !== expectedRevision || !integer(state.revision + 1)) {
    throw new RangeError('Stale or exhausted power ledger revision')
  }
  return state.revision + 1
}

/** Trusted owner command adapters authorize this transition before committing it. */
export function configureSafetyReserve(state: PowerLedger, expectedRevision: number, targetQ: number): PowerLedger {
  validatePowerLedger(state)
  const revision = nextRevision(state, expectedRevision)
  if (!integer(targetQ) || targetQ > state.capacityQ) throw new RangeError('Invalid safety reserve target')
  const safetyQ = Math.min(targetQ, state.freeQ + state.safetyQ)
  return { ...state, revision, safetyTargetQ: targetQ, safetyQ, freeQ: state.freeQ + state.safetyQ - safetyQ }
}

type ReservationResult =
  | { readonly kind: 'rejected'; readonly reason: 'duplicate' | 'shortage' | 'missing'; readonly state: PowerLedger }
  | { readonly kind: 'accepted'; readonly state: PowerLedger; readonly releasedQ: number }

export function reserveFlight(state: PowerLedger, expectedRevision: number, consumerId: string, quanta: number): ReservationResult {
  validatePowerLedger(state)
  const revision = nextRevision(state, expectedRevision)
  if (!validId(consumerId) || !integer(quanta) || quanta === 0) throw new RangeError('Invalid reservation request')
  if (state.reservations.some(reservation => reservation.consumerId === consumerId)) {
    return { kind: 'rejected', reason: 'duplicate', state }
  }
  if (quanta > state.freeQ || state.safetyQ < state.safetyTargetQ) {
    return { kind: 'rejected', reason: 'shortage', state }
  }
  const reservations = [...state.reservations, { consumerId, remainingQ: quanta }]
    .sort((a, b) => idOrder(a.consumerId, b.consumerId))
  return { kind: 'accepted', releasedQ: 0, state: { ...state, revision, freeQ: state.freeQ - quanta, reservations } }
}

// Completion and cancellation have the same settlement: release the balance only.
export function releaseFlight(state: PowerLedger, expectedRevision: number, consumerId: string): ReservationResult {
  validatePowerLedger(state)
  const revision = nextRevision(state, expectedRevision)
  if (!validId(consumerId)) throw new RangeError('Invalid reservation owner')
  const reservation = state.reservations.find(item => item.consumerId === consumerId)
  if (!reservation) return { kind: 'rejected', reason: 'missing', state }
  return { kind: 'accepted', releasedQ: reservation.remainingQ, state: {
    ...state, revision, freeQ: state.freeQ + reservation.remainingQ,
    reservations: state.reservations.filter(item => item.consumerId !== consumerId),
  } }
}

export function allocatePowerTick(state: PowerLedger, expectedRevision: number,
  requests: readonly PowerRequest[], generation: Generation) {
  const openingQ = validatePowerLedger(state)
  const revision = nextRevision(state, expectedRevision)
  if (!integer(generation.maxWatts) || !integer(generation.availableQ)) throw new RangeError('Invalid generation offer')
  const ids = new Set<string>()
  for (const request of requests) {
    if (!validId(request.consumerId) || ids.has(request.consumerId) || !integer(request.priority) ||
        !integer(request.watts) || !eligibility.includes(request.eligibility) ||
        (request.shortage !== 'degrade' && request.shortage !== 'pause')) {
      throw new RangeError('Invalid or duplicate power request')
    }
    ids.add(request.consumerId)
  }
  const ordered = [...requests].sort((a, b) =>
    Number(isCritical(b)) - Number(isCritical(a)) || a.priority - b.priority || idOrder(a.consumerId, b.consumerId))
  let freeQ = state.freeQ, safetyQ = state.safetyQ, spentQ = 0
  const balances = new Map(state.reservations.map(reservation => [reservation.consumerId, reservation.remainingQ]))
  const grants = ordered.map(request => {
    const fromFlight = request.eligibility === 'flight'
    const canUseSafety = request.eligibility === 'life-support' || request.eligibility === 'emergency'
    const reservedQ = balances.get(request.consumerId) ?? 0
    const availableQ = fromFlight ? reservedQ : freeQ + (canUseSafety ? safetyQ : 0)
    const fundedQ = request.shortage === 'pause' && availableQ < request.watts
      ? 0 : Math.min(request.watts, availableQ)
    const fromFlightQ = fromFlight ? fundedQ : 0
    const fromFreeQ = fromFlight ? 0 : Math.min(fundedQ, freeQ)
    const fromSafetyQ = fundedQ - fromFlightQ - fromFreeQ
    if (fromFlightQ > 0) balances.set(request.consumerId, reservedQ - fromFlightQ)
    freeQ -= fromFreeQ
    safetyQ -= fromSafetyQ
    spentQ += fundedQ
    return { consumerId: request.consumerId, requestedQ: request.watts, fundedQ, fromFlightQ, fromFreeQ, fromSafetyQ }
  })

  // Generation settles after consumer draw, as in the predecessor ledger.
  const generatedQ = Math.min(generation.maxWatts, generation.availableQ, state.capacityQ - (openingQ - spentQ))
  const replenishedSafetyQ = Math.min(generatedQ, state.safetyTargetQ - safetyQ)
  const next: PowerLedger = {
    ...state, revision, safetyQ: safetyQ + replenishedSafetyQ,
    freeQ: freeQ + (generatedQ - replenishedSafetyQ),
    reservations: state.reservations.map(({ consumerId }) => ({ consumerId, remainingQ: balances.get(consumerId)! })),
  }
  return { state: next, grants, spentQ, generatedQ, replenishedSafetyQ }
}
