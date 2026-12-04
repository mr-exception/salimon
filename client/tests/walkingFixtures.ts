import { planetDefinition } from '../src/planetDefinition.ts'
import { decodeResourceSave } from '../src/resourceSave.ts'
import { ResourceSession } from '../src/resourceSession.ts'
import { startingScoutLocation, surfaceScoutLocation } from '../src/scoutLocation.ts'
import { captureSite, resolveSurface, siteEntities } from '../src/surfaceSite.ts'
import { point2, type Point2 } from '../src/topDownFrames.ts'
import { createTopDownState, PLAYER_ID } from '../src/topDownRuntime.ts'

export function vesperWalkingSave([x, z]: Point2, [playerX, playerY]: Point2) {
  const definition = planetDefinition('vesper')
  const radius = definition.radiusM + 5
  const address = { bodyId: definition.bodyId, radialM: [x, Math.sqrt(radius ** 2 - x ** 2 - z ** 2), z] as const, yaw: 0 }
  const scoutLocation = surfaceScoutLocation(address), site = resolveSurface(address)
  const base = createTopDownState('exterior', true)
  const anchor = { frame: 'planet:fixture' as const, point: point2(playerX, playerY) }
  const world = { ...base, scoutLocation, frames: site.frames, camera: { ...base.camera, anchor },
    entities: [...base.entities.filter(entity => entity.layer !== 'terrain')
      .map(entity => entity.id === PLAYER_ID ? { ...entity, anchor } : entity), ...siteEntities(site)] }
  const session = new ResourceSession({ getItem: () => null, setItem: () => {} }, world, undefined, undefined,
    () => Date.parse('2026-11-04T00:00:00Z'))
  if (session.error) throw Error(session.error)

  // An older Vesper expedition keeps the flat v1 publication across all sites.
  const { definition: _current, ...legacyStart } = startingScoutLocation().surface
  const opening = resolveSurface(legacyStart)
  const sites = { ...session.snapshot.sites, [opening.id]: captureSite(opening, siteEntities(opening)) }
  const raw = JSON.stringify({ ...session.snapshot, sites }, (_, value) => typeof value === 'bigint' ? String(value) : value)
  decodeResourceSave(raw, base)
  return raw
}
