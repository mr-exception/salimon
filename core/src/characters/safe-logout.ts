import { randomUUID } from 'node:crypto'
import type { ClientSession, Db, Document } from 'mongodb'
import type { Clock } from '../accounts/lifecycle'
import type { PowerLedger } from '../power/powerLedger'
import { nonnegative } from '../ship/ship-custody'
import { forecastPodSurvival, type PodForecastPhase, type PodLoad } from './pod-power'
import { assignedPod, gameplayCommand, gameplayRuns, openPresence, operationalPod, ownedRun,
  type GameplayContext, type Records, type Run } from './presence'
import { requireLifecycleIds, type LifecycleAuthority, type LifecycleFrame, type PodModule } from './run-persistence'

export interface SafeLogoutPorts extends LifecycleAuthority {
  /** Fence physical occupancy, reach and permission until commit. */
  readonly atAssignedPod: (run: Run, pod: PodModule, context: GameplayContext, session: ClientSession) => Promise<boolean>
  /** Read the owner's funded power, current occupants and scheduled loads in the transaction. */
  readonly forecastInputs: (pod: PodModule, context: GameplayContext, session: ClientSession) => Promise<{
    readonly power: PowerLedger
    readonly loads: readonly PodLoad[]
    readonly phases: readonly PodForecastPhase[]
    readonly warningReserveQ: number
  } | null>
  /** Fence current region readiness and a clear, habitable position inside this particular pod. */
  readonly podSpawn: (run: Run, pod: PodModule, context: GameplayContext, session: ClientSession) => Promise<LifecycleFrame | null>
}

interface ExitRequest {
  readonly runId: string
  readonly podId: string
  readonly presenceRevision: number
}

interface Confirmation {
  readonly _id: string
  readonly runId: string
  readonly sessionId: string
  readonly fingerprint: string
}

export function openSafeLogout(db: Db, ports: SafeLogoutPorts, clock?: Clock) {
  const presence = openPresence(db)
  const confirmations = db.collection<Confirmation>('safe_logout_confirmations')

  function execute<Result extends Document>(admitted: GameplayContext, intent: Document,
    work: (records: Records, context: GameplayContext) => Promise<Result>) {
    const context = structuredClone(admitted)
    return gameplayRuns(db, ports, context, clock).execute(gameplayCommand(context, intent),
      records => work(records, context))
  }

  async function target(records: Records, context: GameplayContext, request: ExitRequest) {
    const run = await ownedRun(records, request.runId)
    if (run.status !== 'alive' || run.frame.regionId !== context.regionId) throw Error('Living region authority changed')
    const row = await presence.requireOnline(run, records.session, context.sessionId, request.presenceRevision)
    const assigned = await assignedPod(records, run)
    if (!assigned || assigned.pod._id !== request.podId || !operationalPod(assigned.pod) ||
        assigned.pod.frame.regionId !== context.regionId) throw Error('Assigned operational pod unavailable')
    const { pod, binding } = assigned
    await records.verifyFrame(pod.frame)
    if (!await ports.atAssignedPod(run, pod, context, records.session)) throw Error('Assigned pod inaccessible')
    const fingerprint = JSON.stringify([context.regionId, context.tick.fence, run.revision, row.revision,
      binding._id, binding.revision, pod._id, pod.revision])
    return { run, row, pod, fingerprint }
  }

  function exitRequest(input: ExitRequest): ExitRequest {
    const { runId, podId, presenceRevision } = input
    requireLifecycleIds(runId, podId)
    if (!nonnegative(presenceRevision)) throw Error('Invalid presence revision')
    return { runId, podId, presenceRevision }
  }

  return {
    /** Canonical pod-loss adapter. Unadmitted runs have no simulated occupant. */
    lockPresence: presence.lock,

    admit(context: GameplayContext, runId: string, expectedPresenceRevision: number | null) {
      requireLifecycleIds(runId)
      if (expectedPresenceRevision !== null && !nonnegative(expectedPresenceRevision)) throw Error('Invalid presence revision')
      return execute(context, { kind: 'admit', runId, expectedPresenceRevision }, async (records, context) => {
        let run = await ownedRun(records, runId)
        if (run.status === 'dead') {
          const outcome = await records.terminalOutcome(runId)
          if (!outcome) throw Error('Terminal outcome unavailable')
          return { kind: 'terminal' as const, outcome }
        }
        const row = await presence.lock(run, records.session)
        if (row?.state === 'online' || (row?.revision ?? null) !== expectedPresenceRevision) {
          throw Error('Conflicting or stale admission')
        }
        if (row?.state === 'offline') {
          const assigned = await assignedPod(records, run)
          if (!assigned || !operationalPod(assigned.pod) || assigned.pod.frame.regionId !== context.regionId) {
            throw Error('Assigned operational spawn unavailable')
          }
          const { pod } = assigned
          await records.verifyFrame(pod.frame)
          const frame = await ports.podSpawn(run, pod, context, records.session)
          if (!frame || frame.kind !== 'ship-local' || frame.supportId !== pod.shipId || frame.regionId !== context.regionId) {
            throw Error('Assigned pod spawn unverified')
          }
          run = await records.setFrame(run, frame)
        } else {
          // A newly provisioned run starts at its validated exterior placement.
          await records.verifyFrame(run.frame)
        }
        const next = await presence.change(run, row, { state: 'online', sessionId: context.sessionId }, records.session)
        return { kind: 'admitted' as const, runId, frame: run.frame, presenceRevision: next.revision, controls: 'clear' as const }
      })
    },

    prepare(context: GameplayContext, input: ExitRequest) {
      const request = exitRequest(input)
      const id = randomUUID()
      return execute(context, { kind: 'prepare-safe-exit', ...request }, async (records, context) => {
        const { run, pod, fingerprint } = await target(records, context, request)
        const inputs = await ports.forecastInputs(pod, context, records.session)
        if (!inputs) throw Error('Pod endurance forecast unavailable')
        const loads = [...inputs.loads.filter(load => load.pod.podId !== pod._id),
          { pod: pod.power!, occupant: { runId: run._id, presence: 'offline' as const } }]
        const warning = forecastPodSurvival(inputs.power, loads, pod._id, inputs.phases, inputs.warningReserveQ)
        await confirmations.deleteMany({ runId: run._id }, { session: records.session })
        await confirmations.insertOne({ _id: id, runId: run._id, sessionId: context.sessionId, fingerprint },
          { session: records.session })
        return { confirmationId: id, warning }
      })
    },

    cancel(context: GameplayContext, runId: string, confirmationId: string) {
      requireLifecycleIds(runId, confirmationId)
      return execute(context, { kind: 'cancel-safe-exit', runId, confirmationId }, async (records, context) => {
        const run = await ownedRun(records, runId)
        if (run.status !== 'alive') throw Error('Run is terminal')
        const cancelled = await confirmations.deleteOne({ _id: confirmationId, runId, sessionId: context.sessionId },
          { session: records.session })
        if (!cancelled.deletedCount) throw Error('Unknown or consumed safe logout confirmation')
        return { cancelled: true }
      })
    },

    confirm(context: GameplayContext, input: ExitRequest, confirmationId: string, confirmed: boolean) {
      if (confirmed !== true) throw Error('Affirmative safe logout confirmation required')
      requireLifecycleIds(confirmationId)
      const request = exitRequest(input)
      return execute(context, { kind: 'confirm-safe-exit', ...request, confirmationId }, async (records, context) => {
        const { run, row, fingerprint } = await target(records, context, request)
        const used = await confirmations.deleteOne({ _id: confirmationId, runId: run._id, sessionId: context.sessionId,
          fingerprint }, { session: records.session })
        if (!used.deletedCount) throw Error('Fresh safe logout confirmation required')
        const next = await presence.change(run, row, { state: 'offline', sessionId: null }, records.session)
        return { kind: 'safe-logout' as const, runId: run._id, presenceRevision: next.revision, avatar: 'remove' as const,
          controls: 'clear' as const }
      })
    },
  }
}
