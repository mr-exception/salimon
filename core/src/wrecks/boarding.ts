import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { gameplayCommand, gameplayRuns, openPresence, ownedRun, type GameplayContext, type Run } from '../characters/presence'
import { assertLifecycleFrame, requireLifecycleIds, type LifecycleAuthority, type LifecycleFrame } from '../characters/run-persistence'
import { nonnegative, verifyShipTick } from '../ship/ship-custody'
import type { Wreck } from './terminal-conversion'

type Vector = LifecycleFrame['position']
type Motion = Extract<LifecycleFrame, { kind: 'open-space' }>
type Rotation = Motion['orientation']
type BoardingMotion = Readonly<{ velocity: Vector; angularVelocity: Vector; orientation: Rotation }>

interface BoardingRequest {
  readonly runId: string
  readonly wreckId: string
  readonly passageId: string
  readonly runRevision: number
  readonly presenceRevision: number
}

interface PhysicalPassage {
  readonly tick: GameplayContext['tick']
  readonly wreckId: string
  readonly passageId: string
  readonly mode: 'direct' | 'eva'
  // The current avatar at the crossing, and the current wreck ephemeris in the same inertial frame.
  readonly avatar: Motion
  readonly wreck: Motion
  readonly stationKeeping: boolean
  readonly reachable: boolean
  readonly clear: boolean
  readonly aligned: boolean
  readonly supported: boolean
  readonly hazardPermitsCrossing: boolean
  readonly maxRelativeSpeed: number
}

export interface BoardingPorts extends LifecycleAuthority {
  /**
   * Verify the actual avatar crossing (including the source frame), passage geometry, target motion,
   * access and applicable suit/hazard state. Fence those observations against change in this transaction.
   */
  resolvePassage(run: Run, wreck: Wreck, passageId: string, tick: GameplayContext['tick'],
    session: ClientSession): Promise<PhysicalPassage | null>
  /**
   * Store the re-expressed physical avatar motion in the world checkpoint, in the same transaction as
   * the character anchor. Reject if the world checkpoint has changed or cannot represent the result.
   */
  commitMotion(run: Run, destination: LifecycleFrame, motion: BoardingMotion, tick: GameplayContext['tick'],
    session: ClientSession): Promise<boolean>
}

const subtract = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: Vector, b: Vector): Vector =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

function multiply([ax, ay, az, aw]: Rotation, [bx, by, bz, bw]: Rotation): Rotation {
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz]
}

function crossing(proof: PhysicalPassage, context: GameplayContext, request: BoardingRequest) {
  const { avatar, wreck } = proof
  if (proof.tick.tick !== context.tick.tick || proof.tick.fence !== context.tick.fence ||
      proof.wreckId !== request.wreckId || proof.passageId !== request.passageId ||
      !['direct', 'eva'].includes(proof.mode) ||
      [proof.stationKeeping, proof.reachable, proof.clear, proof.aligned, proof.supported,
        proof.hazardPermitsCrossing].some(value => value !== true) ||
      !Number.isFinite(proof.maxRelativeSpeed) || proof.maxRelativeSpeed < 0) throw Error('No verified wreck passage')
  assertLifecycleFrame(avatar)
  assertLifecycleFrame(wreck)
  if (avatar.kind !== 'open-space' || wreck.kind !== 'open-space' || avatar.regionId !== context.regionId ||
      wreck.regionId !== context.regionId || avatar.supportId !== wreck.supportId ||
      avatar.gravityModelId !== wreck.gravityModelId) throw Error('Wreck passage reference frame changed')

  const offset = subtract(avatar.position, wreck.position)
  // The world velocity of the crossing point includes the wreck's rotation about its origin.
  const relativeVelocity = subtract(subtract(avatar.velocity, wreck.velocity), cross(wreck.angularVelocity, offset))
  if (Math.hypot(...relativeVelocity) > proof.maxRelativeSpeed) throw Error('Wreck passage relative speed exceeded')

  const [x, y, z, w] = wreck.orientation
  const inverse: Rotation = [-x, -y, -z, w]
  const toLocal = ([a, b, c]: Vector): Vector => {
    const [lx, ly, lz] = multiply(multiply(inverse, [a, b, c, 0]), wreck.orientation)
    return [lx, ly, lz]
  }
  const destination: LifecycleFrame = { version: 1, kind: 'wreck-local', regionId: context.regionId,
    supportId: request.wreckId, position: toLocal(offset) }
  const motion = { velocity: toLocal(relativeVelocity), angularVelocity: toLocal(subtract(avatar.angularVelocity, wreck.angularVelocity)),
    orientation: multiply(inverse, avatar.orientation) }
  assertLifecycleFrame(destination)
  if (![...motion.velocity, ...motion.angularVelocity, ...motion.orientation].every(Number.isFinite)) {
    throw Error('Invalid wreck passage motion')
  }
  return { destination, motion }
}

export function openWreckBoarding(db: Db, ports: BoardingPorts, clock: Clock = utcClock) {
  const wrecks = db.collection<Wreck & { boardingLock?: string }>('wreck_custody')
  return {
    board(context: GameplayContext, request: BoardingRequest) {
      const admitted = structuredClone(context)
      const wanted = structuredClone(request)
      requireLifecycleIds(wanted.runId, wanted.wreckId, wanted.passageId)
      verifyShipTick(admitted.tick)
      if (!nonnegative(wanted.runRevision) || !nonnegative(wanted.presenceRevision)) throw Error('Invalid boarding revision')
      // Keep the original observation across Mongo transaction retries.
      let observed: Wreck | undefined
      return gameplayRuns(db, ports, admitted, clock).execute(gameplayCommand(admitted, { ...wanted, kind: 'board-wreck' }),
        async records => {
          const run = await ownedRun(records, wanted.runId)
          if (run.status !== 'alive' || run.frame.regionId !== admitted.regionId || run.revision !== wanted.runRevision ||
              (run.frame.kind === 'wreck-local' && run.frame.supportId === wanted.wreckId)) throw Error('Boarding actor changed')
          await openPresence(db).requireOnline(run, records.session, admitted.sessionId, wanted.presenceRevision)
          await records.verifyFrame(run.frame)
          const target = { _id: wanted.wreckId, regionId: admitted.regionId, version: 1,
            navigation: 'permanently-disabled' } as const
          const wreck = await wrecks.findOne(target, { session: records.session, projection: { boardingLock: 0 } })
          if (!wreck) throw Error('Wreck unavailable')
          if (observed && !isDeepStrictEqual(wreck, observed)) throw Error('Boarding target changed')
          observed ??= structuredClone(wreck)
          const proof = await ports.resolvePassage(run, wreck, wanted.passageId, admitted.tick, records.session)
          if (!proof) throw Error('No verified wreck passage')
          const { destination, motion } = crossing(proof, admitted, wanted)
          // A real write fences against a concurrent move, structural change, or deletion.
          const locked = await wrecks.findOneAndUpdate(target, { $set: { boardingLock: randomUUID() } },
            { session: records.session, returnDocument: 'before', projection: { boardingLock: 0 } })
          if (!isDeepStrictEqual(locked, observed)) throw Error('Boarding target changed')
          const next = await records.setFrame(run, destination)
          if (!await ports.commitMotion(run, destination, motion, admitted.tick, records.session)) {
            throw Error('Boarding motion checkpoint changed')
          }
          return { wreckId: wreck._id, frame: next.frame, motion, runRevision: next.revision }
        })
    },
  }
}
