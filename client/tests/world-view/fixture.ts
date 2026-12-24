import { AUTHORED_SURFACE } from '../../src/authoredSurface.ts'
import { planetDefinition } from '../../src/planetDefinition.ts'
import { ORIGIN, relativeM, translate } from '../../src/coordinates.ts'
import { currentContacts } from '../../src/perspectiveContacts.ts'
import { CatalogIndex, Scanner, SCANNER_RADIUS_M, SCAN_TICKS } from '../../src/scanner.ts'
import type { Body } from '../../src/sampleUniverse.ts'
import type { VisibleWorld } from '../../src/worldView/model.ts'

// Vite configuration and domain tests only. The browser module is projected JSON.
export function visibleFixture(tick: number): VisibleWorld {
  const bodies: Body[] = [
    { id: 'vesper', name: 'Vesper', kind: 'planet', radiusKm: 6200, position: translate(ORIGIN, [-7.8e6, 0, -6e6]) },
    { id: 'vesper-moon', name: 'Vesper Moon', kind: 'moon', radiusKm: 1400,
      position: translate(ORIGIN, [8e6 + (tick - SCAN_TICKS) * 800, 2.8e6, -8e6]) },
    { id: 'hidden-reference', name: 'Withheld relay reference', kind: 'asteroid', radiusKm: 1,
      position: translate(ORIGIN, [SCANNER_RADIUS_M * 2, 0, 0]) },
  ]
  const scanner = new Scanner(new CatalogIndex(bodies))
  scanner.update(tick, ORIGIN)
  const epochS = tick / 60
  const contacts = currentContacts(scanner, ORIGIN).map(body => {
    const planet = planetDefinition(body.id)
    const { bodyId, version, digest } = planet
    return {
      id: body.id, label: body.name, kind: body.kind, radiusM: planet.radiusM,
      positionM: relativeM(body.position, ORIGIN), velocityMps: body.id === 'vesper-moon' ? [48_000, 0, 0] as const : [0, 0, 0] as const,
      surface: { reference: { bodyId, version, digest }, spinRad: epochS / 200,
        inset: body.id === AUTHORED_SURFACE.bodyId ? { siteId: AUTHORED_SURFACE.siteId, bounds: AUTHORED_SURFACE.bounds } : undefined },
    }
  })
  const bodyIds = ['vesper', 'vesper-moon']
  const expected = { id: 'world-view-track-v1', revision: tick, frameId: 'preview-inertial', bodyIds }
  const horizonS = 480
  const allVisible = contacts.length === bodyIds.length && contacts.every(body => bodyIds.includes(body.id))
  return {
    epochS,
    ship: { id: 'scout', label: 'Scout', kind: 'ship', radiusM: 8, positionM: [0, 0, 0], velocityMps: [0, 0, 0] },
    contacts,
    forecast: allVisible && tick !== 540 ? { expected, horizonS, source: {
      ...expected, schemaVersion: 1, originEpochS: epochS, validFromS: epochS, validThroughS: epochS + horizonS,
      bodies: contacts.map(body => ({ id: body.id, radiusM: body.radiusM, centerAtEpochM: body.positionM,
        velocityMps: body.velocityMps, muM3PerS2: body.id === 'vesper' ? 2e15 : 1e13, terrain: [] })),
    } } : undefined,
  }
}
