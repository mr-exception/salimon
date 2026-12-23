import { randomUUID } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import { RunPersistence, requireLifecycleIds, type LifecycleAuthority, type LifecycleCommand } from '../characters/run-persistence'
import { shipKey } from '../ship/ship-custody'
import { verifyUnforcedDockRelease, type DockRelease } from './release'
import { measureDockContact, sampleDockPort, type DockContactLimits, type DockPortMount, type DockPortSample } from './contact'

interface Port {
  readonly bodyId: string
  readonly portId: string
}
export interface LatchRequest {
  readonly source: Port
  readonly target: Port
  readonly approachId?: string
}
type Context = Omit<LifecycleCommand<never>, 'intent'>
export interface DockLink extends LatchRequest {
  readonly _id: string
  readonly version: 1
  readonly regionId: string
  readonly passageId: string
  readonly sourceKind: DockPortSample['bodyKind']
  readonly targetKind: DockPortSample['bodyKind']
}
interface OccupiedPort {
  readonly _id: string
  readonly dockId: string
}

export interface DockingPorts extends LifecycleAuthority {
  /** Require current docking access, funded final approach, supported clearance and direct passage.
   * Fence the underlying source and target observations against change in this transaction. */
  resolveContact(context: Context, request: LatchRequest, session: ClientSession): Promise<{
    readonly source: DockPortMount; readonly target: DockPortMount; readonly limits: DockContactLimits
    readonly passageId: string
  } | null>
  /** Publish the physical constraint and passage in the same durable transaction. */
  installConstraint(context: Context, link: DockLink, session: ClientSession): Promise<boolean>
  /** Authorize release and fence both current inertial poses and the clear passage in the transaction. */
  resolveRelease(context: Context, link: DockLink, session: ClientSession): Promise<DockRelease | null>
  /** Publish the verified handoff and retire the passage in the same durable transaction. */
  releaseConstraint(context: Context, link: DockLink, release: DockRelease, session: ClientSession): Promise<boolean>
}

const matchesPort = (sample: DockPortSample, requested: Port, context: Context) =>
  sample.bodyId === requested.bodyId && sample.portId === requested.portId && sample.regionId === context.regionId &&
  sample.tick.tick === context.tick.tick && sample.tick.fence === context.tick.fence
const occupancyKey = (regionId: string, port: Port) => shipKey(regionId, port.bodyId, port.portId)

/** The source is always a ship. Each opened latch serves one target kind and cannot release links of the other kind. */
export function openDockLatch(db: Db, ports: DockingPorts, targetKind: 'ship' | 'station' = 'ship') {
  const lifecycle = new RunPersistence(db, ports, () => { throw Error('Docking may not replace carried inventory') })
  const links = db.collection<DockLink>('docking_links')
  const occupied = db.collection<OccupiedPort>('docking_port_occupancy')
  return {
    latch(context: Context, request: LatchRequest) {
      requireLifecycleIds(request.source.bodyId, request.source.portId, request.target.bodyId, request.target.portId)
      const { source, target, approachId } = request
      if (approachId !== undefined) requireLifecycleIds(approachId)
      return lifecycle.execute({ ...context, intent: { kind: 'dock-latch', source, target,
        ...(approachId === undefined ? {} : { approachId }) } },
        async ({ session }, command) => {
          const { source, target, approachId } = command.intent
          const contact = await ports.resolveContact(command, { source, target, approachId }, session)
          if (!contact || contact.source.bodyKind !== 'ship' || contact.target.bodyKind !== targetKind ||
              contact.source.body.gravityModelId !== contact.target.body.gravityModelId) {
            throw Error('No verified funded docking contact')
          }
          const sourcePort = sampleDockPort(contact.source)
          const targetPort = sampleDockPort(contact.target)
          if (!matchesPort(sourcePort, source, command) || !matchesPort(targetPort, target, command) ||
              !measureDockContact(sourcePort, targetPort, contact.limits).eligible) throw Error('No verified funded docking contact')
          requireLifecycleIds(contact.passageId)
          const link: DockLink = { _id: randomUUID(), version: 1, regionId: command.regionId, passageId: contact.passageId,
            source, target, ...(approachId === undefined ? {} : { approachId }),
            sourceKind: contact.source.bodyKind, targetKind: contact.target.bodyKind }
          const keys = [occupancyKey(command.regionId, source), occupancyKey(command.regionId, target)]
          if (await occupied.findOne({ _id: { $in: keys } }, { session })) throw Error('Docking port already occupied')
          await occupied.insertMany(keys.map(_id => ({ _id, dockId: link._id })), { session })
          await links.insertOne(link, { session })
          if (!await ports.installConstraint(command, link, session)) throw Error('Docking constraint changed')
          return link
        })
    },
    undock(context: Context, dockId: string) {
      requireLifecycleIds(dockId)
      return lifecycle.execute({ ...context, intent: { kind: 'dock-release', dockId } }, async ({ session }, command) => {
        const link = await links.findOne({ _id: command.intent.dockId, regionId: command.regionId, version: 1, targetKind },
          { session, projection: { passageLock: 0 } })
        if (!link) throw Error('No verified docking release')
        const release = await ports.resolveRelease(command, link, session)
        if (!release) throw Error('No verified docking release')
        verifyUnforcedDockRelease(link, command.tick, release)
        if (!await ports.releaseConstraint(command, link, release, session)) throw Error('Docking release changed')
        const keys = [occupancyKey(command.regionId, link.source), occupancyKey(command.regionId, link.target)]
        const removed = await occupied.deleteMany({ _id: { $in: keys }, dockId: link._id }, { session })
        if (removed.deletedCount !== keys.length || !(await links.deleteOne({ _id: link._id }, { session })).deletedCount) {
          throw Error('Docking custody changed')
        }
        return { dockId: link._id }
      })
    },
  }
}
