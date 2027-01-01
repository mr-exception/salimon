import { surfaceCell, surfaceCellId, SURFACE_SHELL_MARGIN_M } from '../world/surface-cell.ts'
import { openCharts } from '../world/ground.ts'
import { dot, length, scale, sub, type Vec3 } from '../world/vector.ts'
import { coordinateIdentity, describeMark, INSPECTION_RANGE_M, MARKER_GUIDANCE_RANGE_M, type MarkProvenance } from './field-marks.ts'

/** Where someone stands, as the region owner keeps it. */
interface Frame {
  readonly kind: string
  readonly regionId: string
  readonly supportId: string
  readonly position: Vec3
}

/** A published feature that can be inspected from close by. */
export interface Landmark {
  readonly id: string
  readonly label: string
  readonly position: Vec3
}

export interface FieldWorld {
  readonly regionId: string
  readonly bodyId: string
  readonly radiusM: number
  /** Digest of the published geography. It stays the same while terrain and coordinates do. */
  readonly geography: string
  readonly landmarks: readonly Landmark[]
}

export interface FieldMark {
  readonly id: string
  readonly landmarkId: string | null
  readonly provenance: MarkProvenance
  readonly name: string
  readonly note: string
  /** The planet. Records from before there was more than one do not name it. */
  readonly bodyId?: string
  /** From the centre of the planet, in its own axes. */
  readonly position: Vec3
}

export interface RegionVisit {
  readonly regionId: string
  readonly position: Vec3
}

/** What the published features of the live world are called. */
export const LANDMARK_LABELS: Readonly<Record<string, string>> = { mineral: 'Mineral outcrop', biomass: 'Biomass colony' }

/** Exploration rules on the ground of one published zone. Every position comes from the region owner, never from a client. */
export function openSurfaceField({ regionId, bodyId, radiusM, geography, landmarks }: FieldWorld) {
  const features = new Map(landmarks.map(landmark => [landmark.id, landmark]))
  const charts = openCharts(radiusM)
  const shellM = radiusM + SURFACE_SHELL_MARGIN_M

  /** The position of someone who stands outdoors on this ground. */
  function outdoors({ kind, regionId: region, supportId, position }: Frame): Vec3 {
    if (kind !== 'planet-fixed' || region !== regionId || supportId !== bodyId || position.length !== 3 ||
        !position.every(Number.isFinite) || length(position) < radiusM - 1) throw Error('Only possible outdoors on known ground')
    return position
  }
  /** Identity ignores height, so it does not depend on how a position was computed. */
  const shell = (position: Vec3): Vec3 => scale(position, shellM / length(position))

  /** Identity of the spot that someone stands on. */
  const placeId = (frame: Frame) => coordinateIdentity(bodyId, geography, shell(outdoors(frame)))

  return {
    placeId,

    /** Published features within reach of an inspection. Listing them records nothing. */
    landmarksNear(frame: Frame) {
      const at = outdoors(frame)
      return landmarks.filter(({ position }) => length(sub(position, at)) <= INSPECTION_RANGE_M)
    },

    /** One deliberate record of a feature in reach, or of the spot itself. */
    mark(frame: Frame, name: string, note: string, landmarkId?: string): FieldMark {
      const at = outdoors(frame)
      const landmark = landmarkId === undefined ? undefined : features.get(landmarkId)
      if (landmarkId !== undefined && (!landmark || length(sub(landmark.position, at)) > INSPECTION_RANGE_M)) {
        throw Error('Landmark is outside local inspection range')
      }
      return { ...describeMark(placeId(frame), landmark, name, note), bodyId, position: landmark?.position ?? at }
    },

    /** The published surface region around someone outdoors. */
    visit(frame: Frame): RegionVisit {
      const position = outdoors(frame)
      return { regionId: surfaceCellId(bodyId, surfaceCell(shell(position), shellM)), position }
    },

    /** Distance and direction in ground axes to a marker on this ground, or null when none can be given. */
    guidance(frame: Frame, marker: Frame): { readonly distanceM: number; readonly direction: readonly [number, number] } | null {
      if (frame.kind !== 'planet-fixed') return null
      const here = outdoors(frame), way = sub(outdoors(marker), here), distanceM = length(way)
      if (distanceM > MARKER_GUIDANCE_RANGE_M) return null
      const { right, down } = charts.chartAt(here), x = dot(way, right), z = dot(way, down)
      const flat = Math.hypot(x, z)
      return { distanceM, direction: flat ? [x / flat, z / flat] : [0, 0] }
    },
  }
}
