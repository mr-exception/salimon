import { ORIGIN, relativeM } from '../coordinates.ts'
import { sampleGeology } from '../planetGeology.ts'
import type { ResourceSession } from '../resourceSession.ts'
import { localToSurface, surfaceRegion } from '../surfaceCoordinates.ts'
import { sandFraction } from '../terrainIllustration.ts'
import { inPlanet, relativeAnchor } from '../topDownFrames.ts'
import { PLAYER_ID, PLAYER_SPEED_MPS, STEP_2D, type TopDownState } from '../topDownRuntime.ts'
import type { CueId, SoundPosition } from './audioManager.ts'

const STRIDE_M = .68
const WORK_PER_SOUND = 12

export type GatheringSound = { id: string; kind: 'mineral' | 'biological'; work: number }
type ContactSound = { id: CueId; position: SoundPosition }
/** A step to play, if any, and the metres walked since the last one. */
export type Footfall = { remainder: number; cue?: ContactSound }

function surfaceMaterial(world: TopDownState): CueId {
  const anchor = world.entities.find(entity => entity.id === PLAYER_ID)!.anchor
  if (anchor.frame === 'ship:scout') return 'stepDeck'
  const address = world.scoutLocation.surface
  if (address.definition?.version !== 2) return 'stepRegolith'
  const chart = world.frames.surface?.chart ?? surfaceRegion(address, address.definition)
  const [x, y] = relativeM(inPlanet(anchor, world.frames), ORIGIN)
  const geology = sampleGeology(localToSurface(chart, [x, y]), address.definition)
  if (geology.groundType === 'authored-ground') return 'stepRegolith'
  if (geology.groundType === 'polar-ice') return 'stepIce'
  if (geology.groundType === 'fractured-rock' || geology.groundType === 'highland-rock') return 'stepRock'
  return sandFraction(geology.weights) >= .5 ? 'stepSand' : 'stepRegolith'
}

export function footfall(before: TopDownState, next: TopDownState, carriedMetres: number): Footfall {
  if (next.player.mode !== 'walking') return { remainder: 0 }
  const previous = before.entities.find(entity => entity.id === PLAYER_ID)?.anchor
  const current = next.entities.find(entity => entity.id === PLAYER_ID)?.anchor
  const elapsed = next.tick - before.tick
  if (elapsed === 0) return { remainder: carriedMetres }
  if (!previous || !current || elapsed < 0 || next.scoutLocation.binding !== before.scoutLocation.binding ||
    (previous.frame !== current.frame && next.scoutLocation.boardingDoor !== 'open')) return { remainder: 0 }
  const distance = Math.hypot(...relativeAnchor(current, previous, next.frames))
  if (distance > elapsed * PLAYER_SPEED_MPS * STEP_2D + 1e-4) return { remainder: 0 }
  return strideOn(carriedMetres + distance, () => surfaceMaterial(next), current.frame === 'ship:scout')
}

/** Sound a step once the walked metres fill a stride. */
export function strideOn(travelledM: number, material: () => CueId, inside: boolean): Footfall {
  if (travelledM < STRIDE_M) return { remainder: travelledM }
  return { remainder: travelledM % STRIDE_M, cue: { id: material(), position: contactPosition(inside) } }
}

function contactPosition(inside: boolean): SoundPosition {
  // The catalog has no physical atmosphere source. Exterior cues use the
  // player's own suit/contact transmission in every current publication.
  return inside ? { distanceM: 0, rightM: 0, level: .67 } :
    { distanceM: 0, rightM: 0, level: .53, cutoffHz: 1050 }
}

export function committedGathering(world: TopDownState, session: ResourceSession | null): GatheringSound | null {
  const id = session?.activeSourceId
  const kind = id && world.entities.find(entity => entity.id === id)?.source?.kind
  return id && (kind === 'mineral' || kind === 'biological') && session ?
    { id, kind, work: session.progressTicks } : null
}

export function toolContact(before: GatheringSound | null, next: GatheringSound | null, inside: boolean): ContactSound | undefined {
  if (!next || next.work === 0) return
  if (before?.id === next.id && next.work >= before.work &&
    Math.floor(next.work / WORK_PER_SOUND) === Math.floor(before.work / WORK_PER_SOUND) && before.work > 0) return
  return { id: next.kind === 'biological' ? 'mineBiomass' : 'mineMineral', position: contactPosition(inside) }
}
