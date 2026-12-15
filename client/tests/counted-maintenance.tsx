import { createRoot } from 'react-dom/client'
import { TopDownView } from '../src/TopDownView.tsx'
import { ResourceSession } from '../src/resourceSession.ts'
import { SCOUT_RESOURCE_STORES } from '../src/scoutResourceContainer.ts'
import { PLAYER_ID, type Entity2D } from '../src/topDownRuntime.ts'
import { point2 } from '../src/topDownFrames.ts'
import type { ResourceStorage } from '../src/resourceCatalog.ts'
import type { CountedMaintenance } from '../src/countedMaintenance.ts'
import '../src/styles.css'

const key = 'salimon:counted-maintenance-qualification'
const placeholder: Entity2D = {
  id: 'scout:qualification-placeholder',
  appearance: 'crate',
  layer: 'props',
  footprint: { halfWidth: .3, halfHeight: .3 },
  anchor: { frame: 'ship:scout', point: point2(-.65, 2) },
  interaction: { label: 'Construction placeholder', action: 'Contribute', reachM: 2.1 },
}
const stores = { ...SCOUT_RESOURCE_STORES, [placeholder.id]: {
  shipId: 'ship:scout', capacityGrams: 2_000, capacitySlots: 1,
  constructionRequirements: { mineral: 2 },
} }
const maintenance = {
  repair: { id: 'qualification-suit-repair', itemId: 'mineral', hpPerItem: '2/1' },
  toolUpgrades: [{ id: 'qualification-tool-upgrade', ingredients: { mineral: 1 }, workUnitsPerTick: 32 }],
} satisfies CountedMaintenance

createRoot(document.getElementById('root')!).render(<TopDownView gameplay createResourceSession={(storage, base) => {
  const scoped: ResourceStorage = { getItem: () => storage.getItem(key), setItem: (_, value) => storage.setItem(key, value) }
  const anchor = { frame: 'ship:scout' as const, point: point2(.8, 1.1) }
  const world = { ...base, entities: [...base.entities.map(entity => entity.id === PLAYER_ID ? { ...entity, anchor } : entity), placeholder] }
  const open = () => new ResourceSession(scoped, world, stores, undefined, () => 0, undefined, maintenance)
  if (scoped.getItem(key)) return open()
  const fresh = new ResourceSession(scoped, world, stores, undefined, () => 0, { expectedSave: null, wholeCargo: true }, maintenance)
  if (!fresh.transfer({ revision: fresh.snapshot.revision, from: { kind: 'source', id: 'source:landing:mineral:01' }, to: { kind: 'player' }, resourceId: 'mineral', grams: 4_000 })) throw Error(fresh.feedback)
  const fixture = JSON.parse(scoped.getItem(key)!)
  const suit = fixture.inventory.equipment.instances[0]
  suit.remaining = '1999/2'
  suit.location = { kind: 'inventory' }
  scoped.setItem(key, JSON.stringify(fixture))
  return open()
}} />)
