import { isDeepStrictEqual } from 'node:util'
import type { Db } from 'mongodb'
import { nonnegative, shipKey } from '../ship/ship-custody'
import type { DockContactLimits, DockPortMount } from './contact'
import { openDockLatch, type DockingPorts, type LatchRequest } from './latch'
import { openDockPassage, type DockPassageAuthority } from './passage'

type Contact = DockingPorts['resolveContact']
type Release = DockingPorts['resolveRelease']
type MountPose = DockPortMount['body']

interface TerminalApproach {
  readonly operationId: string
  readonly tick: DockPortMount['tick']
  readonly source: { readonly bodyId: string; readonly portId: string; readonly pose: MountPose }
  readonly target: { readonly bodyId: string; readonly portId: string; readonly pose: MountPose }
  readonly outcome: 'complete' | 'insufficient-energy' | 'aborted'
  readonly requestedQ: number
  readonly fundedQ: number
}

interface ShipContact {
  readonly source: DockPortMount
  readonly target: DockPortMount
  readonly limits: DockContactLimits
  readonly passageId: string
  readonly approach: TerminalApproach
}

export interface ShipDockingWorld extends DockPassageAuthority {
  /** Authorize the actor and lock current mounts, both bodies, clearance and the committed flight outcome.
   * The outcome and cumulative flight-only funding come from the owner, never from the latch request. */
  lockTerminalContact(...args: Parameters<Contact>): Promise<ShipContact | null>
  installConstraint: DockingPorts['installConstraint']
  /** Fence both attached ships, the clear passage and release permission. */
  lockAttachedShips(...args: Parameters<Release>): Promise<{
    readonly source: MountPose
    readonly target: MountPose
    readonly passageClear: boolean
  } | null>
  releaseConstraint: DockingPorts['releaseConstraint']
}

const matchesMount = (proof: TerminalApproach['source'], mount: DockPortMount) =>
  proof.bodyId === mount.bodyId && proof.portId === mount.portId && isDeepStrictEqual(proof.pose, mount.body)

/** Ship-to-ship docking adapter. No flight debit occurs here: flight and wear were already settled by the owner. */
export function openShipDocking(db: Db, world: ShipDockingWorld) {
  const consumed = db.collection<{ _id: string; dockId: string }>('docking_consumed_approaches')
  const latch = openDockLatch(db, {
    authorize: world.authorize.bind(world),
    validateFrame: world.validateFrame.bind(world),
    async resolveContact(context, request, session) {
      const contact = await world.lockTerminalContact(context, request, session)
      if (!contact) return null
      const { approach, source, target } = contact
      if (source.bodyKind !== 'ship' || target.bodyKind !== 'ship' ||
          approach.operationId !== request.approachId || approach.outcome !== 'complete' ||
          approach.tick.tick !== context.tick.tick || approach.tick.fence !== context.tick.fence ||
          !nonnegative(approach.requestedQ) || approach.fundedQ !== approach.requestedQ ||
          !matchesMount(approach.source, source) || !matchesMount(approach.target, target)) return null
      return contact
    },
    async installConstraint(context, link, session) {
      if (!link.approachId) return false
      const id = shipKey(link.regionId, link.source.bodyId, link.approachId)
      if (await consumed.findOne({ _id: id }, { session })) throw Error('Docking approach already consumed')
      await consumed.insertOne({ _id: id, dockId: link._id }, { session })
      return world.installConstraint(context, link, session)
    },
    async resolveRelease(context, link, session) {
      if (link.sourceKind !== 'ship' || link.targetKind !== 'ship') return null
      const attached = await world.lockAttachedShips(context, link, session)
      if (attached?.passageClear !== true) return null
      const handoff = (bodyId: string, pose: MountPose) => ({
        bodyId, attached: pose, detached: structuredClone(pose),
      })
      return { tick: context.tick, passageClear: true,
        source: handoff(link.source.bodyId, attached.source), target: handoff(link.target.bodyId, attached.target) }
    },
    releaseConstraint: world.releaseConstraint.bind(world),
  })
  return {
    latch(context: Parameters<typeof latch.latch>[0], request: LatchRequest & { readonly approachId: string }) {
      return latch.latch(context, request)
    },
    traverse: openDockPassage(db, world).traverse,
    undock: latch.undock,
  }
}
