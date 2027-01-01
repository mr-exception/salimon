import { GATHERING_REACH_M } from '../../../core/src/crafting/resourceGathering.ts'
import { SCOUT_LOCKER, SCOUT_POD_BERTH, SCOUT_POINTS, type Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { into, minus } from '../../../core/src/movement/step.ts'
import type { OnlineFrame } from './session.ts'
import { doorAwayM, doorsInReach, GROUND, spotOf } from './world.ts'

/** Machines and storage aboard a Scout. */
export type Fixture = 'storage' | 'core' | 'fabricator' | 'bench' | 'cockpit' | 'locker'

/** Something that the character can use from where it stands. Core checks every use again. */
export type Use =
  | { readonly kind: 'door'; readonly shipId: string; readonly closed: boolean; /** It belongs to the Scout that this one is docked to. */ readonly across?: true }
  | { readonly kind: 'fixture'; readonly fixture: Fixture }
  | { readonly kind: 'outcrop'; readonly id: string; readonly itemId: string }
  | { readonly kind: 'loot' }
  | { readonly kind: 'pod' }
  /** Everyone who is near enough to trade with. */
  | { readonly kind: 'trade' }

/** The published Scout fixtures share this reach. */
const fixtureReachM = 1.9
const fixtures = ['storage', 'core', 'fabricator', 'bench', 'cockpit'] as const

/** Everything in reach, nearest first. Other people come last, so that nobody gets between a player and its work. */
export function usesInReach({ view, own }: OnlineFrame): readonly Use[] {
  const { self, world, scouts, objects, characters } = view
  const place = self && characters.get(self.characterId)?.place
  if (own.posture === 'seated') return [{ kind: 'fixture', fixture: 'cockpit' }]
  if (own.posture === 'in-pod') return [{ kind: 'pod' }]
  if (!place) return []
  const { spot } = own
  const found: { readonly use: Use; readonly distanceM: number }[] = []
  const offer = (use: Use, at: Point2, from: Point2, reachM: number) => {
    const distanceM = Math.hypot(...minus(from, at))
    // Someone who stood up from the chair stands exactly at its limit, and the axes of a docked Scout round that.
    if (distanceM <= reachM + 1e-9) found.push({ use, distanceM })
  }
  for (const door of doorsInReach(spot, view)) {
    found.push({ use: { kind: 'door', shipId: door.id, closed: door.closed, ...(door.flight?.dockedTo !== undefined && door.id !== place.shipId && { across: true }) }, distanceM: doorAwayM(door, spot) })
  }
  // Core lists what lies in reach. All of it is one use.
  for (const { id } of self.loot ?? []) {
    const lying = objects.get(id), at = lying && spotOf(lying.place, view)
    if (at && !found.some(({ use }) => use.kind === 'loot')) offer({ kind: 'loot' }, at.point, spot.point, Infinity)
  }
  const { shipId } = place
  if (shipId === null) {
    for (const { id, place: { shipId, point }, deposit } of objects.values()) {
      if (shipId !== null || !deposit?.remaining || spot.space !== GROUND) continue
      const { itemId } = deposit
      if (Object.hasOwn(GATHERING_REACH_M, itemId)) offer({ kind: 'outcrop', id, itemId }, point, spot.point, GATHERING_REACH_M[itemId as keyof typeof GATHERING_REACH_M])
    }
  } else if (shipId !== world.station?.id) {
    const scout = scouts.get(shipId), local = scout ? into(scout, spot.point) : spot.point
    // A pod can belong to a traveler who may not use the rest of the ship. The one in a wreck is destroyed.
    if (!scout?.wreck) offer({ kind: 'pod' }, SCOUT_POD_BERTH, local, fixtureReachM)
    // Core lists a ship only for a character that may use it.
    if (self.ship?.id === shipId) {
      for (const fixture of fixtures) offer({ kind: 'fixture', fixture }, SCOUT_POINTS[fixture], local, fixtureReachM)
      offer({ kind: 'fixture', fixture: 'locker' }, [SCOUT_LOCKER.x, SCOUT_LOCKER.y], local, SCOUT_LOCKER.reachM)
    }
  }
  const things = found.sort((a, b) => a.distanceM - b.distanceM).map(({ use }) => use)
  return self.partners?.length || self.trade ? [...things, { kind: 'trade' }] : things
}
