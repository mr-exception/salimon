import { SCOUT_ENTRY_ID, SCOUT_ENTRY_REACH_M, SCOUT_FIXTURES, SCOUT_POINTS } from '../../core/src/movement/scout-geometry.ts'
import { point2, type Anchor } from './topDownFrames.ts'
import type { Entity2D } from './topDownRuntime.ts'
export { SCOUT_ENTRY_HALF_WIDTH_M, SCOUT_ENTRY_REACH_M } from '../../core/src/movement/scout-geometry.ts'

export const SCOUT_ANCHORS: Readonly<Record<string, Anchor>> = Object.fromEntries(Object.entries(SCOUT_POINTS)
  .map(([name, [x, y]]) => [name, { frame: 'ship:scout', point: point2(x, y) }]))
export const STORAGE_CAPACITY = { massG: 50_000 } as const
const FIXTURE_ART: Readonly<Record<string, { readonly appearance: Entity2D['appearance']; readonly label?: string; readonly action?: string }>> = {
  'scout:desk': { appearance: 'desk', label: 'Cockpit desk' },
  'scout:chair': { appearance: 'chair', label: 'Cockpit chair' },
  'scout:bed': { appearance: 'bed' },
  'scout:gear-bench': { appearance: 'fabricator', label: 'Gear Crafting Bench', action: 'Use' },
  'scout:core': { appearance: 'core', label: 'Core', action: 'Use' },
  'scout:fabricator': { appearance: 'fabricator', label: 'Fabricator', action: 'Use' },
  'scout:storage': { appearance: 'storage', label: 'Scout Storage · 50 kg' },
  'fixture:crate': { appearance: 'crate' },
}
// The shared footprints are also the visible wall/prop geometry; no roof
// overlay or second interior scene exists.
export function scoutEntities(): Entity2D[] {
  return [
    ...SCOUT_FIXTURES.map(({ id, x, y, halfWidth, halfHeight, reachM }): Entity2D => {
      const { appearance, label, action = 'Inspect' } = FIXTURE_ART[id] ?? { appearance: 'wall' }
      return { id, anchor: { frame: 'ship:scout', point: point2(x, y) }, layer: 'props', appearance,
        footprint: { halfWidth, halfHeight },
        ...(label && reachM !== undefined ? { interaction: { label, action, reachM } } : {}) }
    }),
    // The interior cargo passage remains open. scoutDoor.ts projects the aft
    // door state onto this threshold and its collision footprint.
    { id: SCOUT_ENTRY_ID, anchor: SCOUT_ANCHORS.entry!, layer: 'interior', appearance: 'threshold', interaction: { label: 'Aft boarding door · open', action: 'Close door', reachM: SCOUT_ENTRY_REACH_M } },
  ]
}
