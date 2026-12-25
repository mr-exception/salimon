import { GATHERING_REACH_M } from '../../../core/src/crafting/resourceGathering.ts'
import { SCOUT_LOCKER, SCOUT_POD_BERTH, SCOUT_POINTS, type Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { minus } from '../../../core/src/movement/step.ts'
import type { OnlineFrame } from './session.ts'
import { doorInReach, GROUND, spotOf } from './world.ts'

/** Machines and storage aboard a Scout. */
export type Fixture = 'storage' | 'core' | 'fabricator' | 'bench' | 'cockpit' | 'locker'

/** Something that the character can use from where it stands. Core checks every use again. */
export type Use =
  | { readonly kind: 'door'; readonly shipId: string; readonly closed: boolean }
  | { readonly kind: 'fixture'; readonly fixture: Fixture }
  | { readonly kind: 'outcrop'; readonly id: string; readonly itemId: string }
  | { readonly kind: 'loot' }
  | { readonly kind: 'pod' }

/** The published Scout fixtures share this reach. */
const fixtureReachM = 1.9
const fixtures = ['storage', 'core', 'fabricator', 'bench', 'cockpit'] as const

/** Everything in reach, nearest first. */
export function usesInReach({ view, own }: OnlineFrame): readonly Use[] {
  const { self, scouts, objects, characters } = view
  const place = self && characters.get(self.characterId)?.place
  if (own.posture === 'seated') return [{ kind: 'fixture', fixture: 'cockpit' }]
  if (own.posture === 'in-pod') return [{ kind: 'pod' }]
  if (!place) return []
  const { spot } = own
  const found: { readonly use: Use; readonly distanceM: number }[] = []
  const offer = (use: Use, at: Point2, from: Point2, reachM: number) => {
    const distanceM = Math.hypot(...minus(from, at))
    if (distanceM <= reachM) found.push({ use, distanceM })
  }
  const door = doorInReach(spot, scouts)
  if (door) offer({ kind: 'door', shipId: door.id, closed: door.closed }, SCOUT_POINTS.entry, minus(spot.point, door.at!), Infinity)
  // Core lists what lies in reach. All of it is one use.
  for (const { id } of self.loot ?? []) {
    const lying = objects.get(id), at = lying && spotOf(lying.place, scouts)
    if (at && !found.some(({ use }) => use.kind === 'loot')) offer({ kind: 'loot' }, at.point, spot.point, Infinity)
  }
  const { shipId } = place
  if (shipId === null) {
    for (const { id, place: { shipId, point }, deposit } of objects.values()) {
      if (shipId !== null || !deposit?.remaining || spot.space !== GROUND) continue
      const { itemId } = deposit
      if (Object.hasOwn(GATHERING_REACH_M, itemId)) offer({ kind: 'outcrop', id, itemId }, point, spot.point, GATHERING_REACH_M[itemId as keyof typeof GATHERING_REACH_M])
    }
  } else {
    const at = scouts.get(shipId)?.at
    const local = at && spot.space === GROUND ? minus(spot.point, at) : spot.point
    // A pod can belong to a traveler who may not use the rest of the ship. The one in a wreck is destroyed.
    if (!scouts.get(shipId)?.wreck) offer({ kind: 'pod' }, SCOUT_POD_BERTH, local, fixtureReachM)
    // Core lists a ship only for a character that may use it.
    if (self.ship?.id === shipId) {
      for (const fixture of fixtures) offer({ kind: 'fixture', fixture }, SCOUT_POINTS[fixture], local, fixtureReachM)
      offer({ kind: 'fixture', fixture: 'locker' }, [SCOUT_LOCKER.x, SCOUT_LOCKER.y], local, SCOUT_LOCKER.reachM)
    }
  }
  return found.sort((a, b) => a.distanceM - b.distanceM).map(({ use }) => use)
}
