import type { FlightObservation } from '../flightFeedback.ts'
import type { LoopSources } from './audioManager.ts'

/** The hull transmits engines and landing actuators while the listener is aboard. */
export function flightLoops(flight: FlightObservation, inside: boolean): LoopSources | undefined {
  if (!inside) return
  const { phase, effort } = flight
  if (phase === 'landing') return { flightLanding: { rightM: 0, distanceM: 0, level: .19, cutoffHz: 500 } }
  if (phase === 'lift' || phase === 'thrust' || phase === 'reverse') return {
    flightDrive: { rightM: 0, distanceM: 0, level: effort * .7, cutoffHz: 270 + effort * 460 },
  }
}
