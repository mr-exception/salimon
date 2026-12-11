// Synthetic local sources. This version is independent of the production catalog.
import type { Source, SourceRef } from './kernel.ts'

export const orbitFixture: Source = {
  schemaVersion: 1, id: 'test-orbit', revision: 1, frameId: 'local-inertial',
  originEpochS: 0, validFromS: 0, validThroughS: 500,
  bodies: [{ id: 'center', muM3PerS2: 900, radiusM: 5,
    centerAtEpochM: [0, 0, 0], velocityMps: [0, 0, 0], terrain: [] }],
}
export const orbitReference: SourceRef = {
  id: 'test-orbit', revision: 1, frameId: 'local-inertial', bodyIds: ['center'],
}

export const contactFixture: Source = {
  schemaVersion: 1, id: 'test-contact', revision: 1, frameId: 'local-inertial',
  originEpochS: 0, validFromS: 0, validThroughS: 3,
  bodies: [
    { id: 'moving', muM3PerS2: 1e-18, radiusM: 2,
      centerAtEpochM: [0, 0, 0], velocityMps: [4, 0, 0], terrain: [
        { id: 'ramp', roofM: [[-2, -2, 3], [2, -2, 5], [0, 2, 4]], baseZM: 1 },
      ] },
    { id: 'far', muM3PerS2: 1e-18, radiusM: 3,
      centerAtEpochM: [16, 0, 0], velocityMps: [0, 0, 0], terrain: [] },
  ],
}
export const contactReference: SourceRef = {
  id: 'test-contact', revision: 1, frameId: 'local-inertial', bodyIds: ['moving', 'far'],
}

export const vacuumFixture: Source = {
  schemaVersion: 1, id: 'test-vacuum', revision: 1, frameId: 'local-inertial',
  originEpochS: 0, validFromS: 0, validThroughS: 20, bodies: [],
}
export const vacuumReference: SourceRef = {
  id: 'test-vacuum', revision: 1, frameId: 'local-inertial', bodyIds: [],
}
