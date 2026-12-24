import type { Source, SourceRef } from '../../src/flightPhysics/kernel.ts'
import { surfaceCell, surfaceCellId, SURFACE_SHELL_MARGIN_M } from '../../src/surfaceCell.ts'
import { scale, type Vec3 } from '../../src/math.ts'
import type { SiteSelection } from '../../src/worldView/navigation.ts'
import type { VisibleWorld } from '../../src/worldView/model.ts'

const id = 'qualification-globe'
export const radius = 100
export const spinRadPerS = .08
export const north: Vec3 = [0, 1, 0]
// Published pad center; independent of runtime contact or the camera.
const longitudeFromZ = 1.58808
const radialM = scale([Math.sin(longitudeFromZ), 0, Math.cos(longitudeFromZ)], radius + SURFACE_SHELL_MARGIN_M)
export const pad: SiteSelection = {
  reference: { bodyId: id, version: 1, digest: 'landing-track-published-v1' },
  radialM, siteId: surfaceCellId(id, surfaceCell(radialM, radius + SURFACE_SHELL_MARGIN_M)),
}
export const globe: VisibleWorld = { epochS: 0,
  ship: { id: 'scout', label: 'Scout', kind: 'ship', radiusM: 2, positionM: [0, 0, 120], velocityMps: [0, 0, 0] },
  contacts: [{ id, label: 'Survey Globe', kind: 'planet', radiusM: radius, positionM: [0, 0, 0], velocityMps: [0, 0, 0],
    surface: { reference: pad.reference, spinRad: 0 } }],
}

export const source: Source = {
  schemaVersion: 1, id: 'landing-qualification', revision: 1, frameId: 'landing-fixture-inertial',
  originEpochS: 0, validFromS: 0, validThroughS: 60,
  bodies: [{ id, muM3PerS2: 40_000, radiusM: radius,
    centerAtEpochM: [0, 0, 0], velocityMps: [0, 0, 0], terrain: [] }],
}
export const expected: SourceRef = { id: source.id, revision: 1, frameId: source.frameId, bodyIds: [id] }
