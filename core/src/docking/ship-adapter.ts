import type { Db } from 'mongodb'
import { fundedApproach, openApproachLedger, type TerminalApproach } from './approach'
import type { DockContactLimits, DockPortMount } from './contact'
import { openDockLatch, type DockingPorts, type LatchRequest } from './latch'
import { openDockPassage, type DockPassageAuthority } from './passage'

type Contact = DockingPorts['resolveContact']
type Release = DockingPorts['resolveRelease']
type MountPose = DockPortMount['body']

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

/** Ship-to-ship docking adapter. No flight debit occurs here: flight and wear were already settled by the owner. */
export function openShipDocking(db: Db, world: ShipDockingWorld) {
  const approaches = openApproachLedger(db)
  const latch = openDockLatch(db, {
    authorize: world.authorize.bind(world),
    validateFrame: world.validateFrame.bind(world),
    async resolveContact(context, request, session) {
      const contact = await world.lockTerminalContact(context, request, session)
      if (!contact) return null
      if (contact.source.bodyKind !== 'ship' || contact.target.bodyKind !== 'ship' ||
          !fundedApproach(context, request, contact)) return null
      return contact
    },
    async installConstraint(context, link, session) {
      return await approaches.consume(link, session) && world.installConstraint(context, link, session)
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
