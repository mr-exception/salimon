import { ORIGIN, relativeM, translate } from '../../src/coordinates.ts'
import { currentContacts } from '../../src/perspectiveContacts.ts'
import { CatalogIndex, Scanner, SCANNER_RADIUS_M, SCAN_TICKS } from '../../src/scanner.ts'
import type { Body } from '../../src/sampleUniverse.ts'
import type { VisibleWorld } from './model.ts'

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
  return {
    epochS: tick / 60,
    ship: { id: 'scout', label: 'Scout', kind: 'ship', radiusM: 8, positionM: [0, 0, 0], velocityMps: [0, 0, 0] },
    contacts: currentContacts(scanner, ORIGIN).map(body => ({
      id: body.id, label: body.name, kind: body.kind, radiusM: body.radiusKm * 1000,
      positionM: relativeM(body.position, ORIGIN), velocityMps: body.id === 'vesper-moon' ? [48_000, 0, 0] : [0, 0, 0],
    })),
  }
}
