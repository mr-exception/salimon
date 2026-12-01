import { sampleGeology } from './planetGeology.ts'
import type { ScoutLocation } from './scoutLocation.ts'
import { TAKEOFF_TICKS } from './takeoff.ts'

export const FLIGHT_STARTUP_TICKS = 24
export const TOUCHDOWN_FEEDBACK_TICKS = 60
export type FlightPhase = 'parked' | 'startup' | 'lift' | 'thrust' | 'reverse' | 'coast' | 'landing' | 'recovery' | 'ended'
export interface FlightObservation {
  readonly phase: FlightPhase
  readonly effort: number
  readonly bound: boolean
}

/** A value snapshot of the admitted trajectory, independent of view and speed. */
export function observeFlight(location: ScoutLocation): FlightObservation {
  const { ship, launch, landing, binding } = location
  const bound = binding !== null
  if (ship.mode === 'taking-off' && launch) {
    const elapsed = Math.max(0, ship.tick - launch.startTick)
    const progress = Math.min(1, elapsed / TAKEOFF_TICKS)
    // Normalized radial acceleration from the admitted lift trajectory.
    return { phase: elapsed < FLIGHT_STARTUP_TICKS ? 'startup' : 'lift', effort: (1 - Math.cos(2 * Math.PI * progress)) / 2, bound }
  }
  if (ship.mode === 'landing' && landing) return { phase: 'landing', effort: 0, bound }
  if (ship.mode === 'flying' && ship.throttle !== 0) return {
    phase: ship.throttle > 0 ? 'thrust' : 'reverse', effort: ship.throttle > 0 ? ship.throttle / 100 : -ship.throttle / 200, bound,
  }
  const phase = ship.mode === 'destroyed' ? 'ended' : ship.mode === 'recovering' ? 'recovery' : bound ? 'parked' : 'coast'
  return { phase, effort: 0, bound }
}

export function flightEvent(before: FlightObservation, next: FlightObservation) {
  if (before.phase === 'parked' && next.phase === 'startup') return 'startup'
  if (before.phase === 'landing' && next.phase === 'parked' && next.bound) return 'touchdown'
}

export function canDisturbGround(location: ScoutLocation): boolean {
  const reference = location.surface.definition
  return location.binding !== null && location.ship.mode === 'grounded' && reference?.version === 2
    && sampleGeology(location.surface, reference).groundType === 'basin-regolith'
}
