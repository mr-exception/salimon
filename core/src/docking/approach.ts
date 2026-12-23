import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import { nonnegative, shipKey } from '../ship/ship-custody'
import type { DockPortMount } from './contact'
import type { DockingPorts, DockLink, LatchRequest } from './latch'

interface ApproachedPort {
  readonly bodyId: string
  readonly portId: string
  readonly pose: DockPortMount['body']
}

/** The owner's committed terminal flight outcome and its cumulative flight-only funding. */
export interface TerminalApproach {
  readonly operationId: string
  readonly tick: DockPortMount['tick']
  readonly source: ApproachedPort
  readonly target: ApproachedPort
  readonly outcome: 'complete' | 'insufficient-energy' | 'aborted'
  readonly requestedQ: number
  readonly fundedQ: number
}

const matchesMount = (proof: ApproachedPort, mount: DockPortMount) =>
  proof.bodyId === mount.bodyId && proof.portId === mount.portId && isDeepStrictEqual(proof.pose, mount.body)

/** Bind a fully paid approach to this request, tick, fence and both currently locked poses. */
export function fundedApproach(context: Parameters<DockingPorts['resolveContact']>[0], request: LatchRequest,
  { approach, source, target }: { readonly approach: TerminalApproach; readonly source: DockPortMount; readonly target: DockPortMount }) {
  return approach.operationId === request.approachId && approach.outcome === 'complete' &&
    approach.tick.tick === context.tick.tick && approach.tick.fence === context.tick.fence &&
    nonnegative(approach.requestedQ) && approach.fundedQ === approach.requestedQ &&
    matchesMount(approach.source, source) && matchesMount(approach.target, target)
}

/** An approach funds one latch, even after that dock is released. */
export function openApproachLedger(db: Db) {
  const consumed = db.collection<{ _id: string; dockId: string }>('docking_consumed_approaches')
  return {
    async consume(link: DockLink, session: ClientSession) {
      if (!link.approachId) return false
      const id = shipKey(link.regionId, link.source.bodyId, link.approachId)
      if (await consumed.findOne({ _id: id }, { session })) throw Error('Docking approach already consumed')
      await consumed.insertOne({ _id: id, dockId: link._id }, { session })
      return true
    },
  }
}
