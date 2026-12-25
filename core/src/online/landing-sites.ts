import type { LifecycleFrame } from '../characters/run-persistence'
import type { SiteRefusal } from '../gameplay-network/protocol'
import { WALK_RADIUS_M } from '../movement/surface-physics'
import type { Ground } from '../world/ground'
import { landingPad, LANDING_SITE } from '../world/landing-pad'
import { dot, length, normal, scale, sub, type Vec3 } from '../world/vector'
import { inWorld, type OnlineState, type World } from './region-state'

export interface LandingGround {
  readonly ground: Ground
  readonly terrain: { readonly radiusM: number; elevationM(direction: Vec3): number }
  /** Shared things that stand on the ground. */
  readonly fixed: readonly { readonly frame: LifecycleFrame }[]
}

/** Judge the ground that a Scout wants to land on by the approved values. */
export function openLandingSites({ ground, terrain, fixed }: LandingGround) {
  const near = (site: Vec3, other: Vec3, distanceM: number) => length(sub(site, other)) < distanceM

  /** Hull, door and people use one set of axes, so a site needs one chart all around. */
  function charted(site: Vec3) {
    const chart = ground.chartAt(site), [x, y] = ground.pointOn(chart, site)!
    return ([[40, 0], [-40, 0], [0, 40], [0, -40]] as const).every(([dx, dy]) =>
      dot(ground.chartAt(ground.directionOf(chart, [x + dx, y + dy])).right, chart.right) > 0.99)
  }

  return {
    /** Why a ship cannot land here now, or nothing when it can. Only the starting site of a ship itself, its `home`,
     * lies in the closed area. Things that lie there do not close it, so nobody can take it away. */
    refuse({ ships, avatars }: World, loot: OnlineState['loot'], fence: number, shipId: string, site: Vec3, wrecks: readonly Vec3[], home = false): SiteRefusal | undefined {
      const { padRadiusM, shipSpacingM, closedRadiusM, maxSlopeDeg, maxBumpM } = LANDING_SITE
      const zone: Vec3 = scale([0, 1, 0], terrain.radiusM)
      if (!home && near(scale(normal(site), terrain.radiusM), zone, closedRadiusM)) return 'closed'
      if (Object.values(ships).some(ship => ship.shipId !== shipId && [ship.frame.position, ship.flight?.site, ship.flight?.down && ship.flight.motion.positionM]
        .some(at => at && near(site, at, shipSpacingM)))) return 'ship'
      if (wrecks.some(at => near(site, at, shipSpacingM))) return 'wreck'
      const people = Object.values(avatars).filter(avatar => inWorld(avatar, fence))
      if ([...people, ...fixed, ...home ? [] : Object.values(loot)].some(({ frame: { kind, position } }) =>
        kind === 'planet-fixed' && near(site, position, padRadiusM + WALK_RADIUS_M))) return 'occupied'
      const { slopeDeg, bumpM } = landingPad(terrain, site)
      return slopeDeg > maxSlopeDeg ? 'slope' : bumpM > maxBumpM ? 'rough' : charted(site) ? undefined : 'seam'
    },
  }
}
