import type { ClientSession, Db } from 'mongodb'
import type { Clock } from '../accounts/lifecycle'
import { nonnegative, type LiveTick } from '../ship/ship-custody'
import { stageLoot, type LootAnchor } from './loot-custody'
import { validateCarriedStock } from './provisioning'
import { gameplayCommand, gameplayRuns, openPresence, operationalPod, ownedRun,
  type GameplayContext, type Presence, type Records, type Run } from './presence'
import { requireLifecycleIds, RunPersistence, type DeathCause, type LifecycleAuthority } from './run-persistence'

export interface UnsafeLogoutPorts extends LifecycleAuthority {
  /** Resolve and fence the exact current departure pose and persistent support at this tick. */
  readonly departure: (run: Run, presence: Presence, tick: LiveTick, session: ClientSession) =>
    Promise<(LootAnchor & { readonly tick: LiveTick }) | null>
}

interface ExitRequest {
  readonly runId: string
  readonly presenceRevision: number
  readonly carriedRevision: number
}

/** Shared transaction boundary for intentional logout, the authoritative grace expiry service and
 * death in the world, which no pod prevents. */
export async function settleUnsafeExit(records: Records, run: Run, row: Presence,
  ports: UnsafeLogoutPorts, death?: DeathCause) {
  const cause = death ?? 'unsafe-logout'
  const tick = records.command.tick
  if (run.status !== 'alive' || run._id !== row._id || row.state !== 'online' ||
      row.regionId !== records.command.regionId || row.regionId !== run.frame.regionId) {
    throw Error('Unsafe exit authority changed')
  }
  const binding = await records.bindingForRun(run._id)
  const pod = binding && await records.pod(binding.podId)
  if (binding && !pod) throw Error('Assigned pod state unavailable')
  if (pod) await records.verifyFrame(pod.frame, true)
  const survives = !death && pod !== null && operationalPod(pod)
  const anchor = await ports.departure(run, row, tick, records.session)
  if (!anchor || anchor.tick?.tick !== tick.tick || anchor.tick?.fence !== tick.fence) {
    throw Error('Verified departure anchor unavailable')
  }
  requireLifecycleIds(anchor.proofId)
  await records.verifyFrame(anchor.frame)
  const loot = await stageLoot(records, run, survives ? { reason: 'unsafe-logout' } :
    { reason: 'death', cause, ...(pod && { podId: pod._id }) }, async () => anchor)
  const next = await openPresence(records.db).change(run, row, { state: 'offline', sessionId: null }, records.session)
  const result = { runId: run._id, presenceRevision: next.revision, anchor: anchor.frame,
    lootId: loot.lootId ?? null, controls: 'clear' as const, avatar: 'remove' as const }
  if (survives) {
    await records.replaceCarried(run, loot.inventory, anchor.frame)
    return { kind: 'offline' as const, ...result }
  }
  const released = binding && pod ? (await records.release(run, binding, pod)).run : run
  const outcome = await records.commitTerminal(released, cause, loot.inventory, loot.lootId, pod?._id, anchor.frame)
  return { kind: 'terminal' as const, outcome, ...result }
}

/** Server tick entry point for a character that died awake. The region owner verified its condition. */
export function openLiveDeath(db: Db, ports: UnsafeLogoutPorts) {
  const presence = openPresence(db)
  const systemRuns = new RunPersistence(db, ports, validateCarriedStock)
  return function die(admitted: GameplayContext, { runId, presenceRevision }: Pick<ExitRequest, 'runId' | 'presenceRevision'>, cause: DeathCause) {
    requireLifecycleIds(runId)
    return systemRuns.execute(gameplayCommand(structuredClone(admitted), { kind: 'live-death', runId, presenceRevision, cause }), async records => {
      const run = await ownedRun(records, runId)
      const row = await presence.lock(run, records.session)
      if (!row || row.revision !== presenceRevision) throw Error('Presence of the dying character changed')
      return settleUnsafeExit(records, run, row, ports, cause)
    })
  }
}

export function openUnsafeLogout(db: Db, ports: UnsafeLogoutPorts, clock?: Clock) {
  const presence = openPresence(db)
  return function logout(admitted: GameplayContext, request: ExitRequest) {
    const { runId, presenceRevision, carriedRevision } = request
    requireLifecycleIds(runId)
    if (!nonnegative(presenceRevision) || !nonnegative(carriedRevision)) throw Error('Invalid departure revision')
    const context = structuredClone(admitted)
    return gameplayRuns(db, ports, context, clock).execute(gameplayCommand(context,
      { kind: 'unsafe-logout', runId, presenceRevision, carriedRevision }), async records => {
      const run = await ownedRun(records, runId)
      if (run.status !== 'alive' || run.carried.revision !== carriedRevision) throw Error('Departure custody changed')
      const row = await presence.requireOnline(run, records.session, context.sessionId, presenceRevision)
      return settleUnsafeExit(records, run, row, ports)
    })
  }
}
