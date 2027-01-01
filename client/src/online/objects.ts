import type { ApproachPart } from '../../../core/src/gameplay-network/protocol.ts'
import { GATHERING_TOOL_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import { SCOUT_ENTRY_DOOR, SCOUT_FIXTURES, SCOUT_LOCKER, type Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { minus, outOf } from '../../../core/src/movement/step.ts'
import { WALK_RADIUS_M } from '../../../core/src/movement/surface-physics.ts'
import { itemName } from './cargo.ts'
import type { OnlineFrame } from './session.ts'
import { onlineText } from '../ui/interfaceText.ts'
import { usesInReach, type Fixture, type Use } from './uses.ts'
import { spotOf, type OnlineScout, type OnlineView, type Spot } from './world.ts'

/** Something in the picture that has actions of its own. */
export type SceneObject =
  | { readonly kind: 'part'; readonly shipId: string; readonly part: ApproachPart }
  | { readonly kind: 'outcrop' | 'loot' | 'character'; readonly id: string }

/** How Core names it. */
export const targetIdOf = (object: SceneObject) => object.kind === 'part' ? `${object.shipId}:${object.part}` : object.id

export interface SceneAction {
  readonly id: Use['kind']
  readonly label: string
  readonly use: Use
  readonly available: boolean
  /** Why it cannot be done. Being far away is no reason. */
  readonly reason: string | null
  readonly requiresApproach: boolean
}

export const fixtureNames = { storage: 'Scout Storage', core: 'Energy Core', fabricator: 'Fabricator', bench: 'Gear Crafting Bench', cockpit: 'Scout cockpit', locker: 'Utility locker' } as const
export const noTool = 'You carry no gathering tool. Take one from Scout Storage, or make one at the Fabricator from 1 Banded mineral.'

/** What a use is called, and what doing it is called. */
export function describe(use: Use): readonly [name: string, action: string] {
  switch (use.kind) {
    case 'door': return use.across ? ['Door of the other Scout', use.closed ? onlineText.openOtherDoor : onlineText.closeOtherDoor] : ['Aft boarding door', use.closed ? onlineText.openDoor : onlineText.closeDoor]
    case 'fixture': return [fixtureNames[use.fixture], `Open ${fixtureNames[use.fixture]}`]
    case 'pod': return ['Stasis pod', 'Open Stasis pod']
    case 'trade': return ['Another traveler', 'Trade']
    case 'loot': return ['Dropped belongings', 'Search dropped belongings']
    case 'outcrop': return [itemName(use.itemId), `Gather ${itemName(use.itemId)}`]
  }
}

interface Area { readonly object: SceneObject; readonly at: Point2; readonly halfWidth: number; readonly halfHeight: number }

const partOf: Readonly<Record<string, ApproachPart>> = {
  'scout:desk': 'cockpit', 'scout:chair': 'cockpit', 'scout:bed': 'pod', 'scout:gear-bench': 'bench',
  'scout:core': 'core', 'scout:fabricator': 'fabricator', 'scout:storage': 'storage',
}
const parts = [...SCOUT_FIXTURES, SCOUT_LOCKER, SCOUT_ENTRY_DOOR].flatMap(fixture => {
  const part = fixture === SCOUT_LOCKER ? 'locker' : fixture === SCOUT_ENTRY_DOOR ? 'entry' : partOf[fixture.id]
  return part ? [{ ...fixture, part }] : []
})
/** Thin things are still easy to hit. */
const leastHalfM = .3
/** About as large as they are drawn. */
const outcropHalfM = { mineral: .95, biomass: .7 } as const
const lootHalfM = .4

/** What is drawn at a spot, or nothing. The smaller things on top count first, then the one whose middle is nearer. */
export function objectAt(view: OnlineView, { space, point }: Spot): SceneObject | undefined {
  const { scouts, objects, characters, self } = view
  const things = (list: Iterable<{ readonly id: string; readonly place: Parameters<typeof spotOf>[0] }>, kind: 'outcrop' | 'loot' | 'character', half: (id: string) => number): Area[] =>
    [...list].flatMap(({ id, place }) => {
      const spot = spotOf(place, view)
      return spot?.space === space ? [{ object: { kind, id }, at: spot.point, halfWidth: half(id), halfHeight: half(id) }] : []
    })
  const lying = [...objects.values()].filter(({ marker }) => !marker)
  const itemOf = (id: string) => objects.get(id)!.deposit!.itemId as keyof typeof outcropHalfM
  const fitted = [...scouts.values()].filter(scout => scout.space === space && !scout.wreck).flatMap(scout => parts.flatMap(({ part, x, y, halfWidth, halfHeight }): Area[] => {
    if (part === 'locker' && !scout.locker) return []
    const sideways = scout.turned === 1 || scout.turned === 3, half = [Math.max(leastHalfM, halfWidth), Math.max(leastHalfM, halfHeight)] as const
    return [{ object: { kind: 'part', shipId: scout.id, part }, at: outOf(scout, [x, y]), halfWidth: half[sideways ? 1 : 0], halfHeight: half[sideways ? 0 : 1] }]
  }))
  for (const layer of [
    things(lying.filter(({ deposit }) => !deposit), 'loot', () => lootHalfM),
    things([...characters.values()].filter(({ id, posture }) => id !== self?.characterId && posture === 'standing'), 'character', () => WALK_RADIUS_M),
    fitted,
    things(lying.filter(({ deposit }) => deposit), 'outcrop', id => outcropHalfM[itemOf(id)] ?? outcropHalfM.biomass),
  ]) {
    const [hit] = layer.filter(({ at, halfWidth, halfHeight }) => Math.abs(point[0] - at[0]) <= halfWidth && Math.abs(point[1] - at[1]) <= halfHeight)
      .sort((a, b) => Math.hypot(...minus(a.at, point)) - Math.hypot(...minus(b.at, point)) || targetIdOf(a.object).localeCompare(targetIdOf(b.object)))
    if (hit) return hit.object
  }
  return undefined
}

/** Where an object is drawn, while it is in the picture. */
export function spotOfObject(view: OnlineView, object: SceneObject): Spot | undefined {
  const { scouts, objects, characters } = view
  if (object.kind !== 'part') {
    const place = (object.kind === 'character' ? characters : objects).get(object.id)?.place
    return place && spotOf(place, view)
  }
  const scout = scouts.get(object.shipId), fixture = parts.find(({ part }) => part === object.part)!
  return scout && !scout.wreck && (object.part !== 'locker' || scout.locker) ? { space: scout.space, point: outOf(scout, [fixture.x, fixture.y]) } : undefined
}

/** The latest snapshot as a frame, with the character exactly where Core has it. */
export function coreFrame(view: OnlineView): OnlineFrame | undefined {
  const own = view.self && view.characters.get(view.self.characterId), spot = own && spotOf(own.place, view)
  if (!spot) return
  const shown = { id: own.id, own: true, posture: own.posture, spot, facing: 0, walking: false } as const
  return { view, own: shown, characters: [shown] }
}

/** Why the machines of a Scout cannot be used, as far as this player can know. */
function shut({ view: { self, characters } }: OnlineFrame, { id }: OnlineScout, ownedId: string | undefined): string | null {
  if (self?.ship?.id === id) return null
  // Core tells about a Scout only to those aboard. The own one is always known.
  if (characters.get(self?.characterId ?? '')?.place.shipId === id) return 'You may not use this Scout.'
  return id === ownedId ? null : 'Step inside this Scout first. Only then can you see whether you may use it.'
}

/** What the player can do with an object, from wherever the character stands. `ownedId` is the player's own Scout. */
export function actionsFor(object: SceneObject, frame: OnlineFrame, ownedId: string | undefined): { readonly name: string; readonly actions: readonly SceneAction[] } | undefined {
  const { view, own } = frame, { self, scouts, objects, characters } = view
  if (!self || !spotOfObject(view, object)) return
  const place = characters.get(self.characterId)!.place
  const offer = (use: Use, near: (use: Use) => boolean, reason: string | null) => {
    const inReach = usesInReach(frame).some(near), [name, label] = describe(use)
    const why = reason ?? (own.posture === 'seated' && !inReach ? 'Leave the pilot chair first.' : null)
    return { name, actions: [{ id: use.kind, label, use, available: !why, reason: why, requiresApproach: !inReach }] }
  }
  if (object.kind === 'part') {
    const { shipId, part } = object, scout = scouts.get(shipId)!
    if (part === 'entry') {
      const leads = !scout.flight || scout.space === view.world.station?.id || scout.flight.dockedTo !== undefined
      const across = scout.flight?.dockedTo !== undefined && place.shipId !== shipId
      return offer({ kind: 'door', shipId, closed: scout.closed, ...(across && { across }) }, use => use.kind === 'door' && use.shipId === shipId, leads ? null : 'This door stays shut in flight.')
    }
    if (part === 'pod') return offer({ kind: 'pod' }, use => use.kind === 'pod' && place.shipId === shipId, null)
    const fixture: Fixture = part
    return offer({ kind: 'fixture', fixture }, use => use.kind === 'fixture' && use.fixture === fixture && place.shipId === shipId, shut(frame, scout, ownedId))
  }
  const { id } = object
  if (object.kind === 'loot') return offer({ kind: 'loot' }, use => use.kind === 'loot' && !!self.loot?.some(entry => entry.id === id), null)
  if (object.kind === 'character') return offer({ kind: 'trade' }, use => use.kind === 'trade' && (self.trade?.characterId === id || !!self.partners?.includes(id)), null)
  const { itemId, remaining } = objects.get(id)!.deposit!
  return offer({ kind: 'outcrop', id, itemId }, use => use.kind === 'outcrop' && use.id === id,
    remaining === 0 ? 'This outcrop is empty.' : self.gathering?.targetId === id ? 'You are already gathering here.' :
    self.vitals?.fatigue === 0 ? 'You are too exhausted to work. Rest first.' : self.cargo && !self.cargo.items[GATHERING_TOOL_ID] ? noTool : null)
}

/** What must not change while the character walks to an object. */
export function stateOf({ scouts }: OnlineView, object: SceneObject): string {
  const scout = object.kind === 'part' ? scouts.get(object.shipId) : undefined
  return scout ? JSON.stringify([scout.space, !!scout.flight, object.kind === 'part' && object.part === 'entry' && scout.closed]) : ''
}
