import worldS7P0 from '../../../core/src/world/publications/starter-zone-s000007-v4.json' with { type: 'json' }
import motionS7P0 from '../../../core/src/world/publications/starter-zone-s000007-motion-v4.json' with { type: 'json' }
import environmentS7P0 from '../../../core/src/world/publications/starter-zone-s000007-environment-v1.json' with { type: 'json' }
import stationS7P0 from '../../../core/src/world/publications/starter-zone-s000007-station-v1.json' with { type: 'json' }
import worldS7P1 from '../../../core/src/world/publications/starter-s000007-p01-world-v1.json' with { type: 'json' }
import motionS7P1 from '../../../core/src/world/publications/starter-s000007-p01-motion-v1.json' with { type: 'json' }
import environmentS7P1 from '../../../core/src/world/publications/starter-s000007-p01-environment-v1.json' with { type: 'json' }
import worldS6P0 from '../../../core/src/world/publications/starter-s000006-p00-world-v1.json' with { type: 'json' }
import motionS6P0 from '../../../core/src/world/publications/starter-s000006-p00-motion-v1.json' with { type: 'json' }
import environmentS6P0 from '../../../core/src/world/publications/starter-s000006-p00-environment-v1.json' with { type: 'json' }
import worldS6P1 from '../../../core/src/world/publications/starter-s000006-p01-world-v1.json' with { type: 'json' }
import motionS6P1 from '../../../core/src/world/publications/starter-s000006-p01-motion-v1.json' with { type: 'json' }
import environmentS6P1 from '../../../core/src/world/publications/starter-s000006-p01-environment-v1.json' with { type: 'json' }
import { openSurfaceField } from '../../../core/src/exploration/surface-field.ts'
import { openEnvironment, type Climate } from '../../../core/src/world/environment.ts'
import { openGround, type Ground } from '../../../core/src/world/ground.ts'
import { LANDING_SITE } from '../../../core/src/world/landing-pad.ts'
import { openStation, type Station, type StationPublication } from '../../../core/src/world/station.ts'
import type { Vec3 } from '../math.ts'

/** A planet on which this build can draw and predict play, as Core publishes it. */
export interface PublishedWorld {
  /** Core names it in every snapshot. */
  readonly revision: string
  readonly bodyId: string
  readonly starId: string
  /** The frame of positions on the planet. */
  readonly groundFrame: string
  /** The axes in which people walk anywhere on the planet, the same as in Core. */
  readonly ground: Ground
  /** Core stops walking one centimetre inside the authored flat ground. */
  readonly walkLimitM: number
  /** The planet, as Core flies ships around it. */
  readonly planet: Planet
  readonly starRadiusM: number
  /** The circle around the star, in the axes of the ground. */
  readonly orbit: { readonly radiusM: number; readonly periodS: number; readonly axes: readonly [Vec3, Vec3] }
  readonly ridges: { readonly frequency: number; readonly phase: number }
  /** Not every planet has one. */
  readonly station?: Station
  /** Published conditions at a place. */
  climateAt(position: Vec3): Climate
  /** The identity that Core gives to a spot outdoors. */
  placeIdOf(position: Vec3): string
}
export interface Planet { readonly radiusM: number; readonly muM3PerS2: number }

type Documents = readonly [world: Pick<typeof worldS7P0, 'revision' | 'recipe_sha256' | 'planet' | 'star' | 'physical' | 'terrain' | 'starter'>,
  motion: typeof motionS7P0, environment: typeof environmentS7P0, station?: unknown]

function openWorld([world, motion, environment, station]: Documents): PublishedWorld {
  const { regionId } = world.starter, bodyId = world.planet.id, radiusM = world.physical.radius_meters
  const walkLimitM = world.terrain.landing_cap_radius_meters - .01, planet = { radiusM, muM3PerS2: 6.67430e-11 * motion.planet_mass_kg }
  const field = openSurfaceField({ regionId, bodyId, radiusM, geography: world.recipe_sha256, landmarks: [] })
  const [across, along] = motion.axes as unknown as readonly [Vec3, Vec3]
  return {
    revision: world.revision, bodyId, starId: world.star.id, groundFrame: 'planet:' + regionId, walkLimitM, planet,
    ground: openGround({ radiusM, zoneLimitM: walkLimitM, outerLimitM: LANDING_SITE.closedRadiusM }),
    starRadiusM: motion.star_radius_meters,
    orbit: { radiusM: motion.semi_major_axis_meters, periodS: motion.period_seconds, axes: [across, along] },
    // Core keeps the seed as a 64-bit integer. Only its upper half moves the ridges, and that part survives a JSON number.
    ridges: { frequency: world.terrain.ridge_frequency, phase: Math.floor(world.terrain.seed / 2 ** 32) / 2 ** 32 },
    ...(station !== undefined && { station: openStation(station as StationPublication, planet) }),
    climateAt: openEnvironment(environment, radiusM).climateAt,
    placeIdOf: position => field.placeId({ kind: 'planet-fixed', regionId, supportId: bodyId, position }),
  }
}

/** The approved starting planets. The first one is where every run began before there were others. */
export const onlineWorlds: readonly [PublishedWorld, ...PublishedWorld[]] = [
  openWorld([worldS7P0, motionS7P0, environmentS7P0, stationS7P0]),
  openWorld([worldS6P1, motionS6P1, environmentS6P1]),
  openWorld([worldS6P0, motionS6P0, environmentS6P0]),
  openWorld([worldS7P1, motionS7P1, environmentS7P1]),
]

/** Where everything was that a notebook recorded without naming a planet. */
export const firstBodyId = onlineWorlds[0].bodyId

/** The world that Core names, or nothing when only another build knows it. There is no default. */
export const worldOf = (revision: string) => onlineWorlds.find(world => world.revision === revision)

/** All published motions share this moment, in seconds of the calendar. */
export const referenceUnixS = motionS7P0.reference_unix_seconds
