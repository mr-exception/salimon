import { randomUUID } from 'node:crypto'
import type { ClientSession, Db, Document } from 'mongodb'
import { lockGameplaySession } from '../accounts/gameplay-session'
import { utcClock, type Clock } from '../accounts/lifecycle'
import type { ResourceInventory } from '../crafting/resourceInventory'
import { nonnegative } from '../ship/ship-custody'
import { validatePodPower } from './pod-power'
import { validateCarriedStock } from './provisioning'
import { requireLifecycleIds, RunPersistence, type CharacterRun, type LifecycleAuthority, type LifecycleCommand,
  type PodModule, type RunTransaction } from './run-persistence'

export type Run = CharacterRun<ResourceInventory>
export type Records = RunTransaction<ResourceInventory>
export type GameplayContext = Omit<LifecycleCommand<never>, 'intent'> & { readonly sessionId: string }

export interface GraceWindow {
  readonly clockId: string
  readonly startedAtTick: string
  readonly expiresAtTick: string
}

type PresenceState = { readonly state: 'online'; readonly sessionId: string; readonly grace?: GraceWindow } |
  { readonly state: 'offline'; readonly sessionId: null }

export type Presence = PresenceState & {
  readonly _id: string
  readonly version: 1
  readonly revision: number
  readonly regionId: string
}

export function operationalPod(pod: PodModule) {
  if (!pod.power) return false
  validatePodPower(pod.power)
  return pod.status === 'functional' && pod.power.podId === pod._id && pod.power.operational && pod.power.durability > 0
}

export function gameplayRuns(db: Db, authority: LifecycleAuthority, context: GameplayContext, clock: Clock = utcClock) {
  requireLifecycleIds(context.sessionId)
  return new RunPersistence(db, {
    async authorize(command, session) {
      return await authority.authorize(command, session) &&
        await lockGameplaySession(db, session, command.accountId, context.sessionId, clock.now())
    },
    authorizeRelatedRegion: authority.authorizeRelatedRegion?.bind(authority),
    validateFrame: authority.validateFrame.bind(authority),
    livePod: authority.livePod?.bind(authority),
    transaction: authority.transaction?.bind(authority),
  }, validateCarriedStock)
}

export function gameplayCommand<Intent extends Document>(context: GameplayContext, intent: Intent) {
  const { sessionId, ...command } = context
  return { ...command, intent: { ...intent, sessionId } }
}

export function openPresence(db: Db) {
  const collection = db.collection<Presence & { lock?: string }>('presence_records')

  async function lock(run: Run, session: ClientSession) {
    if (!session.inTransaction()) throw Error('Presence requires a lifecycle transaction')
    const row = await collection.findOneAndUpdate({ _id: run._id, version: 1 },
      { $set: { lock: randomUUID() } }, { session, returnDocument: 'after', projection: { lock: 0 } })
    if (row && (!nonnegative(row.revision) || !((row.state === 'online' && row.sessionId) ||
        (row.state === 'offline' && row.sessionId === null)))) throw Error('Invalid canonical presence')
    return row
  }

  return {
    lock,
    async requireOnline(run: Run, session: ClientSession, sessionId: string, revision: number) {
      const row = await lock(run, session)
      if (row?.state !== 'online' || row.grace || row.sessionId !== sessionId || row.revision !== revision ||
          row.regionId !== run.frame.regionId) throw Error('Online session or presence revision changed')
      return row
    },
    async change(run: Run, observed: Presence | null, state: PresenceState, session: ClientSession) {
      if (!session.inTransaction() || run.status !== 'alive' || (observed && observed._id !== run._id)) {
        throw Error('Invalid presence transition')
      }
      const revision = observed ? observed.revision + 1 : 0
      if (!nonnegative(revision)) throw Error('Invalid presence revision')
      const row: Presence = { _id: run._id, version: 1, revision, regionId: run.frame.regionId, ...state }
      if (!observed) await collection.insertOne(row, { session })
      else if (!(await collection.updateOne({ _id: run._id, version: 1, revision: observed.revision,
        sessionId: observed.sessionId, state: observed.state },
      row.state === 'online' && row.grace ? { $set: row } : { $set: row, $unset: { grace: '' } }, { session })).modifiedCount) {
        throw Error('Presence changed')
      }
      return row
    },
  }
}

export async function ownedRun(records: Records, runId: string) {
  const run = await records.run(runId)
  if (!run || run.accountId !== records.command.accountId || run.actorId !== records.command.actorId) {
    throw Error('Character run authority changed')
  }
  return run
}

export async function assignedPod(records: Records, run: Run) {
  const binding = await records.bindingForRun(run._id)
  if (!binding) return null
  const pod = await records.pod(binding.podId)
  if (!pod) throw Error('Assigned pod state unavailable')
  return { binding, pod }
}
