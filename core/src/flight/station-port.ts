import type { Station } from '../world/station.ts'
import { add, cross, normal, scale, type Vec3 } from '../world/vector.ts'
import { SCOUT_MEETING, type Neighbour } from './meeting.ts'

/** One port of a station as a program meets it. Every port has its own waiting place around the station. */
export function stationNeighbour(station: Station, portId: string, epochS: number): Neighbour {
  const pose = station.poseAt(epochS), { positionM, velocityMps, pullMps2, heading, spin } = pose
  // Behind, ahead and to both sides of the orbit, where waiting takes almost no thrust.
  const behind = scale(normal(velocityMps), -1), aside = normal(cross(positionM, velocityMps))
  const places: readonly Vec3[] = [behind, scale(behind, -1), aside, scale(aside, -1)]
  const place = places[station.ports.findIndex(({ id }) => id === portId)]
  if (!place) throw Error('Station port has no waiting place')
  return { motion: { positionM, velocityMps }, pullMps2, heading, spin, portM: station.portM,
    aft: station.sideOf(pose, portId), waitM: scale(place, SCOUT_MEETING.holdM) }
}

/** Where a docked Scout is, and how it moves with its port. */
export function dockedAt(station: Station, portId: string, epochS: number) {
  const { motion, heading, aft, spin, portM } = stationNeighbour(station, portId, epochS)
  const fromM = scale(aft, portM! + SCOUT_MEETING.portM)
  return { heading, aft: scale(aft, -1), spin: spin!, positionM: add(motion.positionM, fromM),
    velocityMps: add(motion.velocityMps, cross(spin!, fromM)) }
}
