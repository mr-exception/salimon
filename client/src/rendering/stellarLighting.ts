import { relativeM } from '../coordinates.ts'
import { rotateLanding } from '../landing.ts'
import { dot, normal, type Vec3 } from '../math.ts'
import { type Body } from '../sampleUniverse.ts'
import { STEP_SECONDS } from '../simulation.ts'
import type { SurfaceRegion } from '../surfaceCoordinates.ts'
import { rotate2 } from '../topDownFrames.ts'

export function stellarDirection(body: Body, star: Body | undefined): Vec3 | undefined {
  if (!star || star === body) return undefined
  const relative = relativeM(star.position, body.position)
  return Math.hypot(...relative) > 0 ? normal(relative) : undefined
}

/** Use the same body rotation and fixed tick as landing and optical albedo. */
export function surfaceDaylight(body: Body, star: Body | undefined, chart: SurfaceRegion, shipAngle: number, tick: number) {
  const inertial = stellarDirection(body, star)
  if (!inertial) return undefined
  const light = rotateLanding(inertial, body, -tick * STEP_SECONDS)
  const elevation = dot(light, chart.up)
  const [x, y] = rotate2([dot(light, chart.east), dot(light, chart.north)], -shipAngle)
  return { elevation, cast: [-x, -y] as const }
}
