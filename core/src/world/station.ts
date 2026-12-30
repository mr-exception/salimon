import type { Point2 } from '../movement/scout-geometry.ts'
import { add, cross, normal, rotateVector, scale, type Vec3 } from './vector.ts'

/** One authored station. It supplements the world publication and never changes it. */
export interface StationPublication {
  readonly version: number
  readonly revision: string
  readonly bodyId: string
  readonly id: string
  /** A circle around the planet's centre, through `up` towards `along` at the reference epoch. */
  readonly orbit: { readonly altitudeM: number; readonly up: Vec3; readonly along: Vec3; readonly phaseRadians: number }
  /** The deck turns about the axis of the orbit. */
  readonly spin: { readonly degreesPerS: number; readonly phaseRadians: number }
  /** A square hall inside walls of one thickness. */
  readonly hall: { readonly halfM: number; readonly wallM: number }
  /** Openings in the middle of its sides, in the axes of the deck. +y points aft like in a Scout. */
  readonly ports: readonly { readonly id: string; readonly side: Point2 }[]
}

/** Where the station is and how it moves at one time. */
export interface StationPose {
  readonly positionM: Vec3
  readonly velocityMps: Vec3
  /** The pull of the circle that it keeps. */
  readonly pullMps2: Vec3
  /** The deck's up axis, about which it turns. */
  readonly heading: Vec3
  readonly spin: Vec3
  /** The deck's own axes. */
  readonly right: Vec3
  readonly aft: Vec3
}

/** Read the station's published motion. It is exact at any time, so nothing about it needs a checkpoint. */
export function openStation({ version, id, orbit, spin, hall, ports }: StationPublication, { radiusM, muM3PerS2 }: { readonly radiusM: number; readonly muM3PerS2: number }) {
  if (version !== 1 || !(hall.halfM > 0 && hall.wallM > 0) || new Set(ports.map(port => port.id)).size !== ports.length ||
      ports.some(({ side: [x, y] }) => Math.abs(x) + Math.abs(y) !== 1 || x * y !== 0)) throw Error('Unsupported station publication')
  const { up, along } = orbit, axis = normal(cross(up, along))
  const orbitM = radiusM + orbit.altitudeM, rate = Math.sqrt(muM3PerS2 / orbitM ** 3), spinRadPerS = spin.degreesPerS * Math.PI / 180
  return {
    id, hall, ports, orbitM,
    periodS: 2 * Math.PI / rate,
    /** From the centre to the outside of an opening, which is where a Scout docks. */
    portM: hall.halfM + hall.wallM,
    poseAt(epochS: number): StationPose {
      const angle = orbit.phaseRadians + rate * epochS, turned = spin.phaseRadians + spinRadPerS * epochS
      const out = add(scale(up, Math.cos(angle)), scale(along, Math.sin(angle)))
      const aft = rotateVector(up, axis, turned)
      return { positionM: scale(out, orbitM), velocityMps: scale(cross(axis, out), rate * orbitM), pullMps2: scale(out, -rate * rate * orbitM),
        heading: axis, spin: scale(axis, spinRadPerS), right: cross(axis, aft), aft }
    },
    /** The outward direction of a port in space. */
    sideOf({ right, aft }: StationPose, portId: string): Vec3 {
      const port = ports.find(entry => entry.id === portId)
      if (!port) throw Error('Unknown station port')
      return add(scale(right, port.side[0]), scale(aft, port.side[1]))
    },
  }
}
export type Station = ReturnType<typeof openStation>
