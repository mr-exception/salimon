import type { ClientSession, Db } from 'mongodb'
import type { GameplayContext, Run } from '../characters/presence'
import { requireLifecycleIds, type LifecycleAuthority, type LifecycleFrame } from '../characters/run-persistence'
import { currentStationPose, supportTransform, type Inertial, type StationSupport, type SupportedMotion } from '../world/support-frame'
import { cross, dot, length, sub } from '../world/vector'
import { fundedApproach, openApproachLedger, type TerminalApproach } from './approach'
import { measureDockContact, sampleDockPort, type DockContactLimits, type DockPortMount } from './contact'
import { openDockLatch, type DockingPorts, type DockLink, type LatchRequest } from './latch'
import { openDockPassage } from './passage'

/** One authored port, fixed in the station's own frame. Its identity never moves to other geometry. */
export interface StationPort extends Pick<DockPortMount, 'portId' | 'interfaceId' | 'localOffsetM' | 'localOutward' | 'localUp'> {
  readonly stationId: string
  /** Free distance the owner must measure around the approach before a ship may latch. */
  readonly minimumClearanceM: number
  /** The walkable opening: a cylinder centred on the port, along its outward axis. */
  readonly openingRadiusM: number
  readonly openingHalfDepthM: number
}

/** Qualified inputs from the station's owner. Core supplies no geometry or limits of its own. */
export interface StationDockingDesign {
  readonly ports: readonly StationPort[]
  readonly contact: DockContactLimits
  /** How far the attached pair may differ from one rigid body while crossing or releasing. */
  readonly attached: DockContactLimits
}

interface StationContact {
  readonly ship: DockPortMount
  readonly station: StationSupport
  readonly portOperational: boolean
  readonly portOccupied: boolean
  readonly clearanceM: number
  readonly passageId: string
  readonly approach: TerminalApproach
}

interface AttachedStation {
  readonly ship: DockPortMount
  readonly station: StationSupport
  readonly portOperational: boolean
  /** No blockage and nobody part-way through. */
  readonly passageClear: boolean
}

export interface StationDockingWorld extends LifecycleAuthority {
  /** Lock the station's current pose. Every station-local anchor is checked against it. */
  lockStationSupport(stationId: string, context: Pick<GameplayContext, 'regionId' | 'tick'>,
    session: ClientSession): Promise<StationSupport | null>
  /** Authorize docking and lock both bodies, the measured clearance and the committed flight outcome. */
  lockTerminalContact(...args: Parameters<DockingPorts['resolveContact']>): Promise<StationContact | null>
  installConstraint: DockingPorts['installConstraint']
  /** Authorize the crossing and lock the attached pair with the avatar's current inertial motion in the opening. */
  lockCrossing(context: GameplayContext, link: DockLink, run: Run, session: ClientSession):
    Promise<AttachedStation & { readonly avatar: Inertial } | null>
  /** Publish the re-expressed motion in the world checkpoint, in the same transaction as the character anchor. */
  commitMotion(context: GameplayContext, run: Run, destination: LifecycleFrame, motion: SupportedMotion,
    session: ClientSession): Promise<boolean>
  /** Authorize release and lock the attached pair. */
  lockAttached(...args: Parameters<DockingPorts['resolveRelease']>): Promise<AttachedStation | null>
  releaseConstraint: DockingPorts['releaseConstraint']
}

const portKey = (stationId: string, portId: string) => JSON.stringify([stationId, portId])

function authoredPorts({ ports, contact, attached }: StationDockingDesign) {
  const authored = new Map<string, StationPort>()
  for (const port of ports) {
    requireLifecycleIds(port.stationId, port.portId, port.interfaceId)
    const { localOutward: outward, localUp: up } = port
    if (![port.localOffsetM, outward, up].every(vector => vector.length === 3 && [...vector].every(Number.isFinite)) ||
        Math.abs(length(outward) - 1) > 1e-10 || Math.abs(length(up) - 1) > 1e-10 || Math.abs(dot(outward, up)) > 1e-10 ||
        ![port.minimumClearanceM, port.openingRadiusM, port.openingHalfDepthM].every(size => Number.isFinite(size) && size > 0)) {
      throw Error('Invalid station port geometry')
    }
    const key = portKey(port.stationId, port.portId)
    if (authored.has(key)) throw Error('Duplicate station port identity')
    authored.set(key, port)
  }
  for (const limits of [contact, attached]) {
    if (![limits.separationM, limits.relativeSpeedMps, limits.relativeRotationRadS, limits.axisErrorRad, limits.rollErrorRad]
      .every(limit => Number.isFinite(limit) && limit >= 0)) throw Error('Invalid docking contact limits')
  }
  return authored
}

/** Ship-to-station docking over the shared latch, passage and receipts. The approach was already paid for by its flight. */
export function openStationDocking(db: Db, world: StationDockingWorld, authoredDesign: StationDockingDesign) {
  const design = structuredClone(authoredDesign)
  const ports = authoredPorts(design)
  const approaches = openApproachLedger(db)

  function stationMount(port: StationPort, pose: Inertial, tick: DockPortMount['tick'],
    operational: boolean, occupied: boolean): DockPortMount {
    const { stationId: bodyId, portId, interfaceId, localOffsetM, localOutward, localUp } = port
    return { bodyKind: 'station', bodyId, portId, interfaceId, localOffsetM, localOutward, localUp,
      body: pose, tick, operational, occupied }
  }

  /** Both bodies must still be moving as the one rigid body that the latch created. */
  function attachedPair(context: Pick<GameplayContext, 'regionId' | 'tick'>, link: DockLink,
    { ship, station, portOperational }: AttachedStation, crossing: boolean) {
    const port = ports.get(portKey(link.target.bodyId, link.target.portId))
    if (!port || ship.bodyKind !== 'ship' || ship.bodyId !== link.source.bodyId || ship.portId !== link.source.portId ||
        ship.tick.tick !== context.tick.tick || ship.tick.fence !== context.tick.fence) return null
    const pose = currentStationPose(station, link.target.bodyId, context)
    // This dock occupies both ports. A failed port closes the walkway but must not trap the ship.
    const target = sampleDockPort(stationMount(port, pose, context.tick, !crossing || portOperational, false))
    const source = sampleDockPort({ ...ship, occupied: false, operational: !crossing || ship.operational })
    return measureDockContact(source, target, design.attached).eligible ? { port, pose, target } : null
  }

  const authority: LifecycleAuthority = {
    authorize: world.authorize.bind(world),
    authorizeRelatedRegion: world.authorizeRelatedRegion?.bind(world),
    transaction: world.transaction?.bind(world),
    async validateFrame(frame, tick, session) {
      if (frame.kind === 'station-local') {
        const context = { regionId: frame.regionId, tick }
        currentStationPose(await world.lockStationSupport(frame.supportId, context, session), frame.supportId, context)
      }
      return world.validateFrame(frame, tick, session)
    },
  }

  const latch = openDockLatch(db, { ...authority,
    async resolveContact(context, request, session) {
      const port = ports.get(portKey(request.target.bodyId, request.target.portId))
      const found = port && await world.lockTerminalContact(context, request, session)
      if (!found || !(found.clearanceM >= port.minimumClearanceM)) return null
      const pose = currentStationPose(found.station, port.stationId, context)
      const contact = { source: found.ship, limits: design.contact, passageId: found.passageId, approach: found.approach,
        target: stationMount(port, pose, context.tick, found.portOperational, found.portOccupied) }
      return fundedApproach(context, request, contact) ? contact : null
    },
    async installConstraint(context, link, session) {
      return await approaches.consume(link, session) && world.installConstraint(context, link, session)
    },
    async resolveRelease(context, link, session) {
      const attached = await world.lockAttached(context, link, session)
      const pair = attached?.passageClear === true && attachedPair(context, link, attached, false)
      if (!pair) return null
      // Each body keeps the motion it already has, including what the rotating station gave the ship.
      const handoff = (bodyId: string, pose: Inertial) => ({ bodyId, attached: pose, detached: structuredClone(pose) })
      return { tick: context.tick, passageClear: true,
        source: handoff(link.source.bodyId, attached.ship.body), target: handoff(link.target.bodyId, pair.pose) }
    },
    releaseConstraint: world.releaseConstraint.bind(world),
  }, 'station')

  const passage = openDockPassage(db, { ...authority,
    async cross(context, link, run, session) {
      const crossing = await world.lockCrossing(context, link, run, session)
      const pair = crossing?.passageClear === true && attachedPair(context, link, crossing, true)
      if (!pair) return null
      const { avatar, ship } = crossing
      const boarding = run.frame.kind === 'ship-local'
      const { frame, motion } = (boarding ? supportTransform('station-local', link.target.bodyId, pair.pose) :
        supportTransform('ship-local', link.source.bodyId, ship.body)).toLocal(avatar)
      const offset = sub(avatar.position, pair.target.positionM)
      const { outward } = pair.target
      // Off-axis distance and depth, measured in the same inertial frame as both ports.
      if (length(cross(offset, outward)) > pair.port.openingRadiusM ||
          Math.abs(dot(offset, outward)) > pair.port.openingHalfDepthM) return null
      return await world.commitMotion(context, run, frame, motion, session) ? frame : null
    },
  }, 'station')

  return {
    latch(context: Parameters<typeof latch.latch>[0], request: LatchRequest & { readonly approachId: string }) {
      return latch.latch(context, request)
    },
    traverse: passage.traverse,
    undock: latch.undock,
  }
}
