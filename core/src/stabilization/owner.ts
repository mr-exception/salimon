import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { requireLifecycleIds } from '../characters/run-persistence'
import { shipKey, shipTransaction, verifyShipTick, type LiveTick } from '../ship/ship-custody'
import { stepRemoteStabilization, type RemoteInput, type RemoteIntent } from './remote-stabilization'

interface StabilizationCommand {
  readonly regionId: string
  readonly moduleId: string
  readonly operationId: string
  readonly tick: LiveTick
  readonly intent: RemoteIntent
}

type Result = ReturnType<typeof stepRemoteStabilization>
type Acknowledgement = Pick<Result, 'status' | 'firedQ' | 'deployedQ' | 'wrench'>

interface Receipt extends Acknowledgement {
  readonly _id: string
  readonly intent: RemoteIntent
  readonly operationId: string
}

export interface StabilizationAuthority {
  /** Fence the current region owner and the origin ship's authority in the transaction. */
  lock(command: StabilizationCommand, session: ClientSession): Promise<boolean>
  /** Resolve canonical target, mount, ownership, frame and power data for this phase of the region tick. */
  read(command: StabilizationCommand, session: ClientSession): Promise<Omit<RemoteInput, 'tick'> | null>
  /**
   * Commit the updated unit custody, single originating Core allocation and physical
   * target tick together. The region owns the rest of the ship's loads and
   * arbitrates all other contributors to this body's wrench for the same tick.
   */
  write(command: StabilizationCommand, result: Result, session: ClientSession): Promise<void>
}

/** Internal operation boundary. The owner supplies real custody and physics ports. */
export function openRemoteStabilization(db: Db, authority: StabilizationAuthority) {
  const receipts = db.collection<Receipt>('remote_stabilization_ticks')
  return {
    async settle(command: StabilizationCommand): Promise<Acknowledgement> {
      const current = structuredClone(command)
      requireLifecycleIds(current.regionId, current.moduleId, current.operationId)
      verifyShipTick(current.tick)
      return db.client.withSession(session => session.withTransaction(async () => {
        if (!await authority.lock(current, session)) throw Error('Stale stabilization owner or tick')
        const key = shipKey(current.regionId, current.moduleId, current.tick.tick)
        const prior = await receipts.findOne({ _id: key }, { session })
        if (prior) {
          if (prior.operationId !== current.operationId || !isDeepStrictEqual(prior.intent, current.intent)) {
            throw Error('Stabilization tick already settled')
          }
          return { status: prior.status, firedQ: prior.firedQ, deployedQ: prior.deployedQ, wrench: prior.wrench }
        }
        const inputs = await authority.read(current, session)
        if (!inputs || inputs.module.id !== current.moduleId) throw Error('Stabilization module not available')
        const result = stepRemoteStabilization({ ...inputs, tick: current.tick.tick }, current.intent)
        await authority.write(current, result, session)
        const { status, firedQ, deployedQ, wrench } = result
        const acknowledgement = { status, firedQ, deployedQ, wrench }
        await receipts.insertOne({ _id: key, intent: current.intent, operationId: current.operationId, ...acknowledgement },
          { session })
        return acknowledgement
      }, shipTransaction))
    },
  }
}
