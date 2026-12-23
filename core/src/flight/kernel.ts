import { add, clipSphere, clipTerrain, curvedSphere, curvedTerrain, finiteVector, length, scale, subtract, terrainPlanes } from './geometry.ts'
import type { TerrainPatch, Vec3 } from './geometry.ts'

export const lightSpeedMps = 299_792_458
export const maxStepSeconds = 1
const jouleToImpulse = 1 // N·s/J, the approved fictional baseline.

export interface Body {
  readonly id: string
  readonly muM3PerS2: number
  readonly radiusM: number
  readonly centerAtEpochM: Vec3
  readonly velocityMps: Vec3
  readonly terrain: readonly TerrainPatch[]
}
export interface Source {
  readonly schemaVersion: 1
  readonly id: string
  readonly revision: number
  readonly frameId: string
  readonly originEpochS: number
  readonly validFromS: number
  readonly validThroughS: number
  readonly bodies: readonly Body[]
}
export type SourceRef = Pick<Source, 'id' | 'revision' | 'frameId'> & { readonly bodyIds: readonly string[] }

export interface FlightState {
  readonly frameId: string
  readonly epochS: number
  readonly positionM: Vec3
  readonly velocityMps: Vec3
  readonly massKg: number
}

export interface PaidThrust {
  readonly direction: Vec3
  readonly powerW: number
  /** Energy already allocated by the caller for this step. */
  readonly fundedJ: number
}

export interface Contact {
  readonly bodyId: string
  readonly terrainId: string | null
  readonly fraction: number
}
export type StepResult =
  | { readonly kind: 'rejected'; readonly reason: 'sublight-boundary' }
  | { readonly kind: 'advanced' | 'contact'; readonly state: FlightState; readonly contact: Contact | null
    readonly usedJ: number; readonly unusedJ: number; readonly impulseNs: Vec3 }

const zero: Vec3 = [0, 0, 0]
const idOrder = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const positive = (n: number) => Number.isFinite(n) && n > 0
const validId = (value: string) => typeof value === 'string' && /^[A-Za-z0-9_.:-]+$/.test(value)

export class FlightSourceEpochError extends RangeError {}

export function createFlightKernel(input: Source, expected: SourceRef, maxGravitySources = 4) {
  if (!input || !expected || input.schemaVersion !== 1 || !validId(input.id) || !validId(input.frameId) ||
      !Number.isSafeInteger(input.revision) || input.revision < 1 ||
      input.id !== expected.id || input.revision !== expected.revision || input.frameId !== expected.frameId ||
      ![input.originEpochS, input.validFromS, input.validThroughS].every(Number.isFinite) || input.validThroughS < input.validFromS ||
      !Number.isSafeInteger(maxGravitySources) || maxGravitySources < 1 || !Array.isArray(input.bodies) ||
      !Array.isArray(expected.bodyIds) || input.bodies.length !== expected.bodyIds.length) {
    throw new RangeError('Invalid or mismatched flight source')
  }
  const source = structuredClone(input)
  const ids = new Set(expected.bodyIds)
  const bodies = [...source.bodies].sort((a, b) => idOrder(a.id, b.id)).map(body => {
    if (!validId(body.id) || !ids.delete(body.id) || !positive(body.radiusM) || !positive(body.muM3PerS2) ||
        !Array.isArray(body.terrain)) throw new RangeError('Invalid or missing flight body')
    finiteVector(body.centerAtEpochM)
    finiteVector(body.velocityMps)
    if (length(body.velocityMps) >= lightSpeedMps) throw new RangeError('Invalid body ephemeris speed')
    const patchIds = new Set<string>()
    const terrain = [...body.terrain].sort((a, b) => idOrder(a.id, b.id)).map(patch => {
      if (!validId(patch.id) || patchIds.has(patch.id)) throw new RangeError('Invalid flight terrain ID')
      patchIds.add(patch.id)
      return { id: patch.id, planes: terrainPlanes(patch) }
    })
    return { ...body, terrain }
  })

  function checkEpoch(epoch: number) {
    if (!Number.isFinite(epoch) || epoch < source.validFromS || epoch > source.validThroughS) {
      throw new FlightSourceEpochError('Flight source does not cover epoch')
    }
  }

  const relative = (position: Vec3, body: Pick<Body, 'centerAtEpochM' | 'velocityMps'>, epoch: number) =>
    finiteVector(subtract(position, add(body.centerAtEpochM, scale(body.velocityMps, epoch - source.originEpochS))))

  function gravity(positionM: Vec3, epochS: number): Vec3 {
    finiteVector(positionM)
    checkEpoch(epochS)
    const forces = bodies.map(body => {
      const offset = relative(positionM, body, epochS)
      const radius = length(offset)
      if (!positive(radius)) throw new RangeError('Undefined gravity at body center or outside numeric range')
      const acceleration = body.muM3PerS2 / radius / radius
      if (!Number.isFinite(acceleration)) throw new RangeError('Nonfinite gravity')
      return { acceleration, direction: scale(offset, -1 / radius), id: body.id }
    })
    forces.sort((a, b) => b.acceleration - a.acceleration || idOrder(a.id, b.id))
    return finiteVector(forces.slice(0, maxGravitySources)
      .reduce((sum, force) => add(sum, scale(force.direction, force.acceleration)), zero))
  }

  function sweep(fromM: Vec3, toM: Vec3, fromS: number, toS: number, path?: StepPath): Contact | null {
    let first: Contact | null = null
    for (const body of bodies) {
      const start = relative(fromM, body, fromS), end = relative(toM, body, toS)
      const linear = path && finiteVector(subtract(path.linear, scale(body.velocityMps, toS - fromS)))
      const sphere = path && linear ? curvedSphere(start, linear, path.quadratic, body.radiusM)
        : clipSphere(start, end, body.radiusM)
      if (sphere !== null && (!first || sphere < first.fraction)) {
        first = { bodyId: body.id, terrainId: null, fraction: sphere }
      }
      for (const patch of body.terrain) {
        const hit = path && linear ? curvedTerrain(start, linear, path.quadratic, patch.planes)
          : clipTerrain(start, end, patch.planes)
        if (hit !== null && (!first || hit < first.fraction)) {
          first = { bodyId: body.id, terrainId: patch.id, fraction: hit }
        }
      }
    }
    return first
  }

  return createFlightStepper(source.frameId, checkEpoch, gravity, sweep)
}

export interface StepPath {
  readonly linear: Vec3
  readonly quadratic: Vec3
}

function previousFloat(value: number): number {
  if (value === 0) return -Number.MIN_VALUE
  const bits = new DataView(new ArrayBuffer(8))
  bits.setFloat64(0, value)
  bits.setBigUint64(0, bits.getBigUint64(0) + (value > 0 ? -1n : 1n))
  return bits.getFloat64(0)
}

function epochAtOrBefore(startS: number, limitS: number): number {
  let epochS = startS + limitS
  // Recover the signed roundoff of the sum, including cancellation around TT zero.
  const roundedOffset = epochS - startS
  const sumError = (startS - (epochS - roundedOffset)) + (limitS - roundedOffset)
  if (sumError < 0 || roundedOffset > limitS) epochS = previousFloat(epochS)
  return epochS
}

function representContact(startS: number, durationS: number, fraction: number, path: StepPath, backoffM: number) {
  const limitS = durationS * fraction
  let epochS = epochAtOrBefore(startS, limitS)
  if ((epochS - startS) / durationS > fraction) epochS = previousFloat(epochS)
  const elapsed = epochS - startS
  const representedFraction = elapsed / durationS
  // The norm of the affine path derivative is bounded by its endpoint norms.
  const maxTravelM = Math.max(length(path.linear), length(add(path.linear, scale(path.quadratic, 2))))
  if (!(elapsed > 0 && elapsed <= limitS && representedFraction <= fraction &&
        (fraction - representedFraction) * maxTravelM <= backoffM)) {
    throw new FlightSourceEpochError('Flight contact cannot be represented within the spatial backoff budget')
  }
  return { epochS, elapsed, fraction: representedFraction }
}

export function createFlightStepper(
  frameId: string,
  checkEpoch: (epochS: number) => void,
  gravity: (positionM: Vec3, epochS: number) => Vec3,
  sweep: (fromM: Vec3, toM: Vec3, fromS: number, toS: number, path?: StepPath) => Contact | null,
  { contactBackoffM }: { contactBackoffM?: number } = {},
) {
  function firstContact(fromM: Vec3, toM: Vec3, fromS: number, toS: number): Contact | null {
    finiteVector(fromM)
    finiteVector(toM)
    checkEpoch(fromS)
    checkEpoch(toS)
    if (toS < fromS) throw new RangeError('Flight sweep reverses epoch')
    return sweep(fromM, toM, fromS, toS)
  }

  function step(initial: FlightState, seconds: number, thrust?: PaidThrust): StepResult {
    if (initial.frameId !== frameId || !positive(initial.massKg) || !positive(seconds) || seconds > maxStepSeconds) {
      throw new RangeError('Invalid flight state, frame or step duration')
    }
    finiteVector(initial.positionM)
    finiteVector(initial.velocityMps)
    const finalEpoch = contactBackoffM === undefined ? initial.epochS + seconds : epochAtOrBefore(initial.epochS, seconds)
    checkEpoch(initial.epochS)
    checkEpoch(finalEpoch)
    if (!(finalEpoch > initial.epochS)) throw new RangeError('Flight step below epoch resolution')
    const funding = thrust?.fundedJ ?? 0
    let direction = zero, poweredSeconds = 0
    if (thrust) {
      if (!Number.isFinite(thrust.powerW) || thrust.powerW < 0 || !Number.isFinite(funding) ||
          funding < 0 || funding > thrust.powerW * seconds) throw new RangeError('Invalid flight funding')
      const heading = length(finiteVector(thrust.direction))
      if (!positive(heading)) throw new RangeError('Invalid flight thrust direction')
      direction = [thrust.direction[0] / heading, thrust.direction[1] / heading, thrust.direction[2] / heading]
      if (funding > 0) {
        // Division can round a fully funded segment below its exact step duration.
        poweredSeconds = funding === thrust.powerW * seconds ? seconds : Math.min(seconds, funding / thrust.powerW)
      }
      if (funding > 0 && !(initial.epochS + poweredSeconds > initial.epochS)) {
        throw new RangeError('Funded duration below epoch resolution')
      }
    }
    const rejected = { kind: 'rejected', reason: 'sublight-boundary' } as const
    if (length(initial.velocityMps) >= lightSpeedMps) return rejected

    const initialContact = firstContact(initial.positionM, initial.positionM, initial.epochS, initial.epochS)
    if (initialContact) return { kind: 'contact', state: initial, contact: initialContact, usedJ: 0, unusedJ: funding, impulseNs: [...zero] }
    let state = initial, usedJ = 0, impulseNs: Vec3 = [...zero]
    const segments = poweredSeconds > 0 && poweredSeconds < seconds
      ? [{ seconds: poweredSeconds, joules: funding }, { seconds: seconds - poweredSeconds, joules: 0 }]
      : [{ seconds, joules: funding }]
    let backoffM = contactBackoffM
    for (const [index, part] of segments.entries()) {
      const endEpoch = index === segments.length - 1 ? finalEpoch : (
        backoffM === undefined ? state.epochS + part.seconds : epochAtOrBefore(state.epochS, part.seconds)
      )
      if (!(endEpoch > state.epochS)) throw new RangeError('Flight segment below epoch resolution')
      const durationS = backoffM === undefined ? part.seconds : endEpoch - state.epochS
      const powerW = part.joules > 0 ? thrust!.powerW : 0
      const joules = backoffM === undefined ? part.joules : Math.min(part.joules, powerW * durationS)
      const a = gravity(state.positionM, state.epochS)
      if (backoffM !== undefined) {
        // Budget each boundary adjustment before sweeping or spending the segment.
        const speedBound = length(state.velocityMps) +
          (length(a) + jouleToImpulse * powerW / state.massKg) * Math.max(durationS, part.seconds)
        backoffM -= speedBound * Math.abs(durationS - part.seconds)
        if (!(backoffM >= 0)) throw new FlightSourceEpochError('Flight segment exceeds the spatial backoff budget')
      }
      const dv = scale(direction, jouleToImpulse * joules / state.massKg)
      const drift = finiteVector(add(state.velocityMps, scale(add(scale(a, durationS), dv), 0.5)))
      if (length(drift) >= lightSpeedMps) return rejected
      const linear = finiteVector(scale(state.velocityMps, durationS))
      const quadratic = finiteVector(scale(add(scale(a, durationS), dv), 0.5 * durationS))
      const positionAt = (fraction: number) =>
        finiteVector(add(state.positionM, scale(add(linear, scale(quadratic, fraction)), fraction)))
      const candidate = positionAt(1)
      const contact = sweep(state.positionM, candidate, state.epochS, endEpoch, { linear, quadratic })
      const sweptFraction = contact?.fraction ?? 1
      const sweptElapsed = durationS * sweptFraction
      const { fraction, elapsed, epochS } = contact && sweptFraction > 0 && sweptFraction < 1 && backoffM !== undefined
        ? representContact(state.epochS, durationS, sweptFraction, { linear, quadratic }, backoffM)
        : { fraction: sweptFraction, elapsed: sweptElapsed, epochS: sweptFraction === 1 ? endEpoch : state.epochS + sweptElapsed }
      const positionM = contact ? positionAt(fraction) : candidate
      const b = gravity(positionM, epochS)
      const spent = backoffM === undefined ? joules * fraction : Math.min(joules, powerW * elapsed)
      const poweredDelta = contact ? scale(direction, jouleToImpulse * spent / state.massKg) : dv
      const velocityMps = finiteVector(add(add(state.velocityMps, scale(add(a, b), 0.5 * elapsed)), poweredDelta))
      if (length(velocityMps) >= lightSpeedMps) return rejected
      usedJ += spent
      impulseNs = add(impulseNs, scale(direction, jouleToImpulse * spent))
      state = { ...state, epochS, positionM, velocityMps }
      if (contact) {
        return { kind: 'contact', state, contact: { ...contact, fraction: (epochS - initial.epochS) / seconds },
          usedJ, unusedJ: funding - usedJ, impulseNs }
      }
    }
    return { kind: 'advanced', state, contact: null, usedJ, unusedJ: funding - usedJ, impulseNs }
  }

  return { gravity, firstContact, step }
}
