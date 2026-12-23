import { add, finiteVector, length, scale, subtract, type Vec3 } from './geometry.ts'
import { createFlightStepper, type StepPath } from './kernel.ts'
import { openVesperMotionSource } from '../world/vesper-motion-source.ts'

// Archived native contact search limits, applied to point geometry in this kernel.
const contactToleranceM = 0.001
// Share the travel error budget between spatial subdivision and TT backoff.
const contactBackoffM = contactToleranceM / 2
const maxSweepIntervals = 4096
export const vesperTtFrameId = 'vesper-v1-translating-tt'
export class VesperSweepUncertainError extends RangeError {}

type Terrain = Awaited<ReturnType<typeof openVesperMotionSource>>['terrain']

function sweepTerrain(terrain: Terrain, start: Vec3, { linear, quadratic }: StepPath): number | null {
  const coordinateScale = Math.max(terrain.radiusM, length(start), length(linear), length(quadratic))
  const roundingM = 64 * Number.EPSILON * coordinateScale
  if (!(roundingM <= contactToleranceM / 8)) {
    throw new VesperSweepUncertainError('Vesper sweep exceeds coordinate precision')
  }
  const bound = terrain.radialClearanceLipschitz
  const clearance = (position: Vec3, radius: number) =>
    radius <= terrain.radiusM ? radius - terrain.radiusM : radius - terrain.radiusM - terrain.elevationM(position)
  if (clearance(start, length(start)) <= contactToleranceM) return 0

  const velocityAt = (fraction: number) => length(add(linear, scale(quadratic, 2 * fraction)))
  const intervals: [number, number][] = [[0, 1]]
  for (let visited = 0; intervals.length; visited++) {
    if (visited === maxSweepIntervals) throw new VesperSweepUncertainError('Vesper sweep exhausted interval budget')
    const [a, b] = intervals.pop()!
    const mid = (a + b) / 2
    const position = add(start, scale(add(linear, scale(quadratic, mid)), mid))
    const radius = length(position)
    // The norm of the affine derivative is convex, so endpoint speeds bound travel
    // from the midpoint to either end. Apply the native clearance bound only outside the base sphere.
    const reachM = (b - a) * Math.max(velocityAt(a), velocityAt(b)) / 2 + roundingM
    if (radius - reachM > terrain.radiusM &&
        clearance(position, radius) - bound * reachM > contactToleranceM) continue
    if (2 * reachM <= contactToleranceM - contactBackoffM) return a
    if (mid === a || mid === b) throw new VesperSweepUncertainError('Vesper sweep exhausted fraction precision')
    intervals.push([mid, b], [a, mid])
  }
  return null
}

/** Opt-in point-flight kernel. epochS is SI seconds from the pinned reference TT instant. */
export async function openVesperFlightKernel(worldBytes: string, motionBytes: string,
  referenceDigests?: Parameters<typeof openVesperMotionSource>[2]) {
  const source = await openVesperMotionSource(worldBytes, motionBytes, referenceDigests)
  function gravity(positionM: Vec3, epochS: number): Vec3 {
    finiteVector(positionM)
    const sample = source.sampleTtOffsetS(epochS)
    let acceleration = scale(sample.originAccelerationMps2, -1)
    for (const body of sample.bodies) {
      const offset = finiteVector(subtract(body.centerM, positionM))
      const radius = length(offset)
      if (!(radius > 0 && Number.isFinite(radius))) throw new RangeError('Undefined Vesper frame gravity')
      acceleration = add(acceleration, scale(scale(offset, 1 / radius), body.muM3PerS2 / radius / radius))
    }
    return finiteVector(acceleration)
  }

  const kernel = createFlightStepper(vesperTtFrameId, source.checkTtOffsetS, gravity,
    (fromM, toM, _fromS, _toS, path) => {
      // Vesper alone is solid in the archived local world. Its zero-spin axes share
      // the translating origin, so the kernel polynomial is already body-local.
      const fraction = sweepTerrain(source.terrain, fromM, path ?? { linear: subtract(toM, fromM), quadratic: [0, 0, 0] })
      return fraction === null ? null : { bodyId: source.arrival.bodyId, terrainId: 'vesper-v1-radial', fraction }
    }, { contactBackoffM })
  return { ...kernel, frameId: vesperTtFrameId, referenceEpoch: source.referenceEpoch }
}
