import type { ClientSession, Db } from 'mongodb'
import type { Clock } from '../accounts/lifecycle'
import { nonnegative, verifyShipTick, type LiveTick } from '../ship/ship-custody'
import { POD_TICK_HZ } from './pod-power'
import { gameplayCommand, gameplayRuns, openPresence, ownedRun,
  type GameplayContext, type GraceWindow, type Presence, type Records, type Run } from './presence'
import { requireLifecycleIds, RunPersistence, type LifecycleFrame } from './run-persistence'
import { validateCarriedStock } from './provisioning'
import { settleUnsafeExit, type UnsafeLogoutPorts } from './unsafe-logout'

const CHECKPOINT_SUSPEND_MS = 30_000

export interface DisconnectPorts extends UnsafeLogoutPorts {
  /** Fence the active shared clock and verified checkpoint head, including any recovery barrier. */
  readonly liveClock: (tick: LiveTick, regionId: string, session: ClientSession) => Promise<{
    readonly clockId: string
    readonly tick: LiveTick
    readonly verifiedCheckpointAgeMs: number
  } | null>
  /** Only a network-loss event for the observed session qualifies. Crash and drain events return false. */
  readonly networkLoss: (run: Run, row: Presence, tick: LiveTick, session: ClientSession) => Promise<boolean>
  /** The authority itself, not the player, ended the observed session. Such an outage earns no grace credit or loss. */
  readonly authorityInterrupted?: (run: Run, row: Presence, tick: LiveTick, session: ClientSession) => Promise<boolean>
  /** Read and fence the living avatar at the current simulated tick, with resolved support. */
  readonly avatarFrame: (run: Run, row: Presence, tick: LiveTick, session: ClientSession) => Promise<LifecycleFrame | null>
}

interface GraceRequest {
  readonly runId: string
  readonly presenceRevision: number
}

function requestOf(request: GraceRequest) {
  const { runId, presenceRevision } = request
  requireLifecycleIds(runId)
  if (!nonnegative(presenceRevision)) throw Error('Invalid grace presence revision')
  return { runId, presenceRevision }
}

export function openDisconnectGrace(db: Db, ports: DisconnectPorts, graceSeconds = 60, clock?: Clock) {
  const durationTicks = graceSeconds * POD_TICK_HZ
  if (!nonnegative(durationTicks) || !durationTicks) throw Error('Invalid disconnect grace duration')
  const graceTicks = BigInt(durationTicks)
  const presence = openPresence(db)
  const systemRuns = new RunPersistence(db, ports, validateCarriedStock)

  async function live(records: Records) {
    const { tick, regionId } = records.command
    const receipt = await ports.liveClock(tick, regionId, records.session)
    if (!receipt || receipt.tick.fence !== tick.fence || receipt.tick.tick !== tick.tick ||
        !nonnegative(receipt.verifiedCheckpointAgeMs) || receipt.verifiedCheckpointAgeMs >= CHECKPOINT_SUSPEND_MS) {
      throw Error('Live clock or verified checkpoint unavailable')
    }
    requireLifecycleIds(receipt.clockId)
    return receipt.clockId
  }

  async function readGrace(records: Records, request: GraceRequest, expectedSession?: string) {
    const run = await ownedRun(records, request.runId)
    if (run.status === 'dead') {
      const outcome = await records.terminalOutcome(run._id)
      if (!outcome) throw Error('Terminal outcome unavailable')
      return { kind: 'terminal' as const, outcome }
    }
    const row = await presence.lock(run, records.session)
    if (!row || row.state !== 'online' || !row.grace || row.revision !== request.presenceRevision ||
        row.regionId !== records.command.regionId || row.regionId !== run.frame.regionId ||
        (expectedSession !== undefined && expectedSession !== row.sessionId)) throw Error('Grace presence changed')
    const clockId = await live(records)
    const { startedAtTick, expiresAtTick } = row.grace
    for (const tick of [startedAtTick, expiresAtTick]) verifyShipTick({ fence: records.command.tick.fence, tick })
    const current = BigInt(records.command.tick.tick)
    if (clockId !== row.grace.clockId || current < BigInt(startedAtTick) ||
        BigInt(expiresAtTick) <= BigInt(startedAtTick)) throw Error('Grace clock continuity unverified')
    return { kind: 'grace' as const, run, row, expired: current >= BigInt(expiresAtTick) }
  }

  async function restore(records: Records, run: Run, row: Presence, sessionId: string) {
    const frame = await ports.avatarFrame(run, row, records.command.tick, records.session)
    if (!frame || frame.regionId !== records.command.regionId) throw Error('Current avatar frame unavailable')
    const advanced = await records.setFrame(run, frame)
    const next = await presence.change(advanced, row, { state: 'online', sessionId }, records.session)
    return { kind: 'reconnected' as const, runId: run._id, frame, presenceRevision: next.revision, controls: 'clear' as const }
  }

  const graceResult = (run: Run, revision: number, grace: GraceWindow) => ({ kind: 'grace' as const, runId: run._id,
    presenceRevision: revision, expiresAtTick: grace.expiresAtTick, avatar: 'retain' as const, controls: 'clear' as const })

  return {
    /** Server event entry point. Runtime applies the acknowledged directive by revision.
     * The region owner authorizes it because a revoked session must still lose its live controls.
     */
    disconnect(admitted: GameplayContext, input: GraceRequest) {
      const request = requestOf(input)
      const context = structuredClone(admitted)
      requireLifecycleIds(context.sessionId)
      return systemRuns.execute(gameplayCommand(context,
        { kind: 'network-disconnect', ...request }), async records => {
        const run = await ownedRun(records, request.runId)
        const row = await presence.lock(run, records.session)
        if (run.status !== 'alive' || row?.state !== 'online' || row.sessionId !== context.sessionId ||
            row.regionId !== context.regionId || row.regionId !== run.frame.regionId) throw Error('Disconnect authority changed')
        if (row.grace && row.revision - 1 === request.presenceRevision) return graceResult(run, row.revision, row.grace)
        if (row.revision !== request.presenceRevision || row.grace) throw Error('Disconnect presence changed')
        const clockId = await live(records)
        if (!await ports.networkLoss(run, row, records.command.tick, records.session)) {
          throw Error('Unexpected network loss unverified')
        }
        const startedAtTick = records.command.tick.tick
        const expiresAtTick = String(BigInt(startedAtTick) + graceTicks)
        verifyShipTick({ fence: context.tick.fence, tick: expiresAtTick })
        const grace = { clockId, startedAtTick, expiresAtTick }
        const next = await presence.change(run, row, { state: 'online', sessionId: row.sessionId, grace }, records.session)
        return graceResult(run, next.revision, grace)
      })
    },

    reconnect(admitted: GameplayContext, input: GraceRequest) {
      const request = requestOf(input)
      const context = structuredClone(admitted)
      return gameplayRuns(db, ports, context, clock).execute(gameplayCommand(context,
        { kind: 'grace-reconnect', ...request }), async records => {
        const found = await readGrace(records, request)
        if (found.kind === 'terminal') return found
        if (found.expired) throw Error('Disconnect grace expired')
        return restore(records, found.run, found.row, context.sessionId)
      })
    },

    /** Resume a living avatar after an authority outage. A grace window from before the outage is void. */
    resume(admitted: GameplayContext, input: GraceRequest) {
      const request = requestOf(input)
      const context = structuredClone(admitted)
      return gameplayRuns(db, ports, context, clock).execute(gameplayCommand(context,
        { kind: 'outage-resume', ...request }), async records => {
        const run = await ownedRun(records, request.runId)
        const row = await presence.lock(run, records.session)
        if (run.status !== 'alive' || row?.state !== 'online' || row.revision !== request.presenceRevision ||
            row.regionId !== context.regionId || row.regionId !== run.frame.regionId) throw Error('Interrupted presence changed')
        await live(records)
        if (!await ports.authorityInterrupted?.(run, row, records.command.tick, records.session)) {
          throw Error('Authority interruption unverified')
        }
        return restore(records, run, row, context.sessionId)
      })
    },

    /** Server tick entry point, authorized by the current region owner even if the old B1 session expired. */
    expire(disconnected: GameplayContext, input: GraceRequest) {
      const request = requestOf(input)
      const context = structuredClone(disconnected)
      requireLifecycleIds(context.sessionId)
      return systemRuns.execute(gameplayCommand(context, { kind: 'grace-expiry', ...request }), async records => {
        const found = await readGrace(records, request, context.sessionId)
        if (found.kind === 'terminal') return found
        if (!found.expired) throw Error('Disconnect grace is still active')
        return settleUnsafeExit(records, found.run, found.row, ports)
      })
    },
  }
}
