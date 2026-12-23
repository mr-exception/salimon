import { ORIGIN, relativeM } from './coordinates.ts'
import { crossesScoutEntry } from '../../core/src/movement/walking.ts'
import { convertAnchor, type Anchor, type Point2, type WorldFrames } from './topDownFrames.ts'

// Ownership changes only across the open aft threshold, after collision sweeps.
// Merely approaching another hull edge must never board the ship.
export function crossScoutEntry(before: Anchor, after: Anchor, frames: WorldFrames, doorOpen = true): Anchor {
  if (frames.ship.parent === null) return after
  const local = (anchor: Anchor): Point2 => {
    const [x, y] = relativeM(convertAnchor(anchor, frames.ship.id, frames).point, ORIGIN)
    return [x, y]
  }
  const aboard = after.frame === frames.ship.id
  if (!crossesScoutEntry(local(before), local(after), aboard)) return after
  if (!doorOpen) return before
  return convertAnchor(after, aboard ? frames.planet.id : frames.ship.id, frames)
}

// In-memory hooks for a future authoritative reconnect adapter. Keep the split
// Position (including bigint cells) and frame identity, never a flattened world
// Number or camera position. Collision/spawn validation belongs to that adapter.
export interface PlayerLocation { readonly anchor: Anchor; readonly facing: number }
export function copyPlayerLocation(location: PlayerLocation): PlayerLocation {
  return { anchor: { frame: location.anchor.frame, point: {
    cell: [...location.anchor.point.cell], offsetM: [...location.anchor.point.offsetM],
  }, ...(location.anchor.chart ? {chart: structuredClone(location.anchor.chart)} : {}) }, facing: location.facing }
}
