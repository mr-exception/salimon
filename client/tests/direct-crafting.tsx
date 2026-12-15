import { createRoot } from 'react-dom/client'
import { TopDownView } from '../src/TopDownView.tsx'
import { ResourceSession } from '../src/resourceSession.ts'
import { PLAYER_ID } from '../src/topDownRuntime.ts'
import { point2 } from '../src/topDownFrames.ts'
import '../src/styles.css'

const key = 'salimon:direct-crafting-qualification'
createRoot(document.getElementById('root')!).render(<TopDownView gameplay createResourceSession={(storage, initial) => {
  const scoped = { getItem: () => storage.getItem(key), setItem: (_key: string, value: string) => storage.setItem(key, value) }
  const world = { ...initial, entities: initial.entities.map(entity => entity.id === PLAYER_ID
    ? { ...entity, anchor: { frame: 'ship:scout' as const, point: point2(-.65, 3.9) } } : entity) }
  if (scoped.getItem()) return new ResourceSession(scoped, world, undefined, undefined, () => 0, undefined, undefined, true)
  const session = new ResourceSession(scoped, world, undefined, undefined, () => 0, { expectedSave: null, wholeCargo: true }, undefined, true)
  if (!session.transfer({ revision: session.snapshot.revision, resourceId: 'mineral', grams: 2_000,
    from: { kind: 'source', id: 'source:landing:mineral:01' }, to: { kind: 'player' } }) ||
    !session.deposit('mineral', 1_000, session.snapshot.revision)) throw Error(session.error || session.feedback)
  return session
}} />)
