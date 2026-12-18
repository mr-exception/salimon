import type { ClientSession, Db } from 'mongodb'
import { lockGameplaySession } from '../accounts/gameplay-session'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { PRIMARY_ITEM_CATALOG, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../crafting/catalog'
import { validateEquipment } from '../crafting/equipment'
import { partitionCharacterPossessions, type PrimaryItemCatalog } from '../crafting/primaryItems'
import { nonnegative, type LiveTick } from '../ship/ship-custody'
import { stageLoot, type LootAnchor } from './loot-custody'
import { assignedPod, gameplayCommand, gameplayRuns, openPresence, operationalPod, ownedRun,
  type GameplayContext, type Run } from './presence'
import { requireLifecycleIds, type LifecycleFrame, type PodModule } from './run-persistence'
import { openTransferInvitations, type TransferInvitationPorts } from './transfer-invitation'
import type { UnsafeLogoutPorts } from './unsafe-logout'

export interface StasisTransferPorts extends TransferInvitationPorts, UnsafeLogoutPorts {
  /** Fence the clear protected interior and destination readiness in the same owner transaction. */
  readonly arrival: (run: Run, pod: PodModule, tick: LiveTick, session: ClientSession) => Promise<{
    readonly frame: LifecycleFrame
    readonly proofId: string
    readonly ready: boolean
    readonly habitable: boolean
    readonly outsideUnsafe: boolean
  } | null>
  /** Resolve loot from the offline occupant's actual pod, independent of any old avatar pose. */
  readonly offlineLootAnchor: (run: Run, pod: PodModule, tick: LiveTick, session: ClientSession) => Promise<LootAnchor | null>
  /** Resolve whether an avatar still inside the pod would exit into a hazardous environment. */
  readonly exitHazard: (run: Run, pod: PodModule, tick: LiveTick, session: ClientSession) => Promise<boolean | null>
  /** Fence a nearby donor's explicit offer and recipient's acceptance for this exact instance. */
  readonly equipmentGift: (donor: Run, recipient: Run, pod: PodModule, gearId: string,
    tick: LiveTick, session: ClientSession) => Promise<boolean>
}

const hasSuit = (run: Run) => run.carried.inventory.equipment?.instances.some(item => item.location.kind === 'equipped') === true

export function openStasisTransfer(db: Db, ports: StasisTransferPorts, secret: Uint8Array,
  primary: PrimaryItemCatalog = PRIMARY_ITEM_CATALOG, clock: Clock = utcClock) {
  const presence = openPresence(db)
  const invitations = openTransferInvitations(db, ports, secret, clock)

  return {
    invitations,

    commit(admitted: GameplayContext, request: { readonly runId: string; readonly proposalId: string }) {
      const { runId, proposalId } = request
      requireLifecycleIds(runId, proposalId)
      const context = structuredClone(admitted)
      return gameplayRuns(db, ports, context, clock).execute(gameplayCommand(context,
        { kind: 'commit-stasis-transfer', runId, proposalId }), records =>
        invitations.withApproval(records, context, { runId, proposalId }, async target => {
          const { invitee, pod, inviteePresence, previous, occupant, offlineOccupant, destinationBinding } = target
          const { tick } = records.command
          const { session } = records
          const destination = await ports.arrival(invitee, pod, tick, session)
          if (destination?.ready !== true || destination.habitable !== true ||
              typeof destination.outsideUnsafe !== 'boolean' || destination.frame?.kind !== 'ship-local' ||
              destination.frame.supportId !== pod.shipId || destination.frame.regionId !== pod.frame.regionId) {
            throw Error('Verified habitable destination unavailable')
          }
          requireLifecycleIds(destination.proofId)
          await records.verifyFrame(destination.frame, true)
          const departure = await ports.departure(invitee, inviteePresence, tick, session)
          if (!departure || departure.tick?.tick !== tick.tick || departure.tick.fence !== tick.fence) {
            throw Error('Verified transfer departure unavailable')
          }
          requireLifecycleIds(departure.proofId)
          await records.verifyFrame(departure.frame)
          const loot = await stageLoot(records, invitee, { reason: 'stasis-transfer' }, async () => departure, primary)

          let destinationPod = pod
          let offlineOutcome
          if (offlineOccupant && destinationBinding) {
            const offlineLoot = await stageLoot(records, offlineOccupant, { reason: 'death', cause: 'reassigned', podId: pod._id },
              () => ports.offlineLootAnchor(offlineOccupant, pod, tick, session), primary)
            const ended = await records.terminate(offlineOccupant, destinationBinding, pod, 'reassigned',
              offlineLoot.inventory, offlineLoot.lootId)
            destinationPod = ended.pod
            offlineOutcome = ended.outcome
          } else if (occupant && destinationBinding) {
            destinationPod = (await records.release(occupant, destinationBinding, pod)).pod
          }
          const unbound = previous ? (await records.release(invitee, previous.binding, previous.pod)).run : invitee
          const relocated = await records.replaceCarried(unbound, loot.inventory, destination.frame)
          const assigned = await records.bind(relocated, destinationPod)
          const next = await presence.change(relocated, inviteePresence,
            { state: 'online', sessionId: context.sessionId }, session)
          return { kind: 'transferred' as const, runId, bindingId: assigned._id, podId: pod._id, frame: destination.frame,
            proofId: destination.proofId, presenceRevision: next.revision, lootId: loot.lootId ?? null,
            offlineOutcome: offlineOutcome ?? null, controls: 'clear' as const, warnBeforeExit: destination.outsideUnsafe }
        }))
    },

    checkPodExit(admitted: GameplayContext, runId: string, presenceRevision: number) {
      requireLifecycleIds(runId)
      if (!nonnegative(presenceRevision)) throw Error('Invalid exit presence revision')
      const context = structuredClone(admitted)
      return gameplayRuns(db, ports, context, clock).execute(gameplayCommand(context,
        { kind: 'check-stasis-pod-exit', runId, presenceRevision }), async records => {
        const run = await ownedRun(records, runId)
        if (run.status !== 'alive' || run.frame.regionId !== context.regionId) throw Error('Exit authority changed')
        await presence.requireOnline(run, records.session, context.sessionId, presenceRevision)
        const assigned = await assignedPod(records, run)
        if (!assigned || assigned.pod.frame.regionId !== context.regionId) throw Error('Pod exit unavailable')
        const hazard = await ports.exitHazard(run, assigned.pod, records.command.tick, records.session)
        if (typeof hazard !== 'boolean') throw Error('Pod exterior hazard unknown')
        return { warnBeforeExit: hazard && !hasSuit(run) }
      })
    },

    acceptEquipment(admitted: GameplayContext, requested: { readonly runId: string; readonly donorRunId: string;
      readonly gearId: string; readonly presenceRevision: number; readonly carriedRevision: number;
      readonly donorCarriedRevision: number }) {
      const { runId, donorRunId, gearId, presenceRevision, carriedRevision, donorCarriedRevision } = requested
      requireLifecycleIds(runId, donorRunId, gearId)
      if (runId === donorRunId || ![presenceRevision, carriedRevision, donorCarriedRevision].every(nonnegative)) {
        throw Error('Invalid equipment acceptance')
      }
      const context = structuredClone(admitted)
      return gameplayRuns(db, ports, context, clock).execute(gameplayCommand(context,
        { kind: 'accept-pod-equipment', runId, donorRunId, gearId, presenceRevision, carriedRevision, donorCarriedRevision }),
      async records => {
        const { session } = records
        const recipient = await ownedRun(records, runId)
        const donor = await records.run(donorRunId)
        if (recipient.status !== 'alive' || donor?.status !== 'alive' ||
            recipient.frame.regionId !== context.regionId || donor.frame.regionId !== context.regionId ||
            recipient.carried.revision !== carriedRevision || donor.carried.revision !== donorCarriedRevision) {
          throw Error('Equipment custody revision or authority changed')
        }
        await presence.requireOnline(recipient, session, context.sessionId, presenceRevision)
        const giving = await presence.lock(donor, session)
        const assigned = await assignedPod(records, recipient)
        if (!assigned || !operationalPod(assigned.pod) || assigned.pod.frame.regionId !== context.regionId ||
            giving?.state !== 'online' || giving.grace || giving.regionId !== context.regionId ||
            !await lockGameplaySession(db, session, donor.accountId, giving.sessionId, clock.now()) ||
            !await ports.equipmentGift(donor, recipient, assigned.pod, gearId, records.command.tick, session)) {
          throw Error('Nearby equipment offer unavailable')
        }
        const original = donor.carried.inventory
        const received = recipient.carried.inventory
        const stock = validateEquipment(original.equipment)
        const root = stock.instances.find(item => item.id === gearId && item.location.kind === 'inventory')
        if (!root) throw Error('Only packed ordinary equipment may be offered')
        const carried = received.equipment ? validateEquipment(received.equipment) : { version: 1 as const, generation: 0, instances: [] }
        const attachments = stock.instances.filter(item => item.location.kind === 'installed' && item.location.suitId === root.id)
        const moved = new Set([root.id, ...attachments.map(item => item.id)])
        const nextDonor = { ...original, equipment: { ...stock, instances: stock.instances.filter(item => !moved.has(item.id)) } }
        const nextRecipient = { ...received, equipment: { ...carried, generation: Math.max(carried.generation, stock.generation),
          instances: [...carried.instances, root, ...attachments] } }
        for (const [run, inventory] of [[donor, nextDonor], [recipient, nextRecipient]] as const) {
          partitionCharacterPossessions(run._id, { inventory, primary: run.primaryItems ?? [] },
            RESOURCE_CATALOG, WHOLE_ITEM_CATALOG, primary)
          await records.replaceCarried(run, inventory, run.frame)
        }
        return { gearId, recipientRevision: carriedRevision + 1, donorRevision: donorCarriedRevision + 1 }
      })
    },
  }
}
