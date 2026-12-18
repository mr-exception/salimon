import { randomUUID } from 'node:crypto'
import type { ClientSession, Db } from 'mongodb'
import { PRIMARY_ITEM_CATALOG } from '../crafting/catalog'
import type { PrimaryItemCatalog } from '../crafting/primaryItems'
import { stageLoot, type Loot, type LootAnchor } from './loot-custody'
import type { ResourceInventory } from '../crafting/resourceInventory'
import { nonnegative, type LiveTick } from '../ship/ship-custody'
import { validatePodPower, type PodFailure, type PodPowerState } from './pod-power'
import { validateCarriedStock } from './provisioning'
import { requireLifecycleIds, RunPersistence, type CharacterRun, type DeathCause, type LifecycleAuthority,
  type LifecycleCommand, type PodModule, type RunTransaction, type SpawnBinding } from './run-persistence'

type Run = CharacterRun<ResourceInventory>
type Records = RunTransaction<ResourceInventory>
type Cause = 'claim' | 'unassign' | 'dismantle' | 'destroyed' | 'power'
interface Action {
  readonly kind: Cause
  readonly podId: string
  readonly expectedPodRevision: number
}

interface Presence {
  // Grace is online while an avatar is still present.
  readonly state: 'online' | 'offline'
  readonly revision: number
  readonly grace?: unknown
}

interface Interaction {
  readonly physicalOccupantRunId: string | null
}

type PowerTickOutcome = { readonly pod: PodPowerState; readonly failure?: PodFailure }

interface BindingPorts extends LifecycleAuthority {
  /** Fence the current presence revision against reconnects and logout in this same transaction. */
  readonly lockPresence: (run: Run, session: ClientSession) => Promise<Presence | null>
  /**
   * Verify live session, actual reach/occupancy and permissions for the action. Dismantle checks
   * structural support. Destruction requires a verified simulated causal event and any required
   * deliberate-action approval. This port fences the underlying facts until commit.
   */
  readonly verifyInteraction: (action: Action, pod: PodModule, actor: Run | null,
    tick: LiveTick, session: ClientSession) => Promise<Interaction | null>
  /** Stage the shared live settlement and debit in this transaction. Resolve actual online
   * occupancy here; assignment alone is not occupation. Offline stasis is occupied. Outage returns null.
   */
  readonly settlePower: (pod: PodModule, assigned: { runId: string; presence: Presence['state'] } | null,
    tick: LiveTick, session: ClientSession) => Promise<PowerTickOutcome | null>
  /** Resolve a physically recoverable anchor and fence its support. Physical loot geometry belongs to D2. */
  readonly validateLoot: (run: Run, loot: Loot, tick: LiveTick, session: ClientSession) =>
    Promise<LootAnchor | null>
}

interface Confirmation {
  readonly _id: string
  readonly accountId: string
  readonly actorId: string
  readonly regionId: string
  readonly fingerprint: string
}

type Context = Omit<LifecycleCommand<never>, 'intent'>
type Target = Awaited<ReturnType<typeof readTarget>>

const isDeliberate = (kind: Cause) => kind === 'claim' || kind === 'unassign' || kind === 'dismantle'

function prepareAction(action: Action): Action {
  if (!action || Object.keys(action).sort().join(',') !== 'expectedPodRevision,kind,podId' ||
      !['claim', 'unassign', 'dismantle', 'destroyed', 'power'].includes(action.kind) ||
      !nonnegative(action.expectedPodRevision)) throw Error('Invalid pod binding action')
  requireLifecycleIds(action.podId)
  return structuredClone(action)
}

async function presence(ports: BindingPorts, run: Run, session: ClientSession) {
  const found = await ports.lockPresence(run, session)
  if (!found || !nonnegative(found.revision) || !['online', 'offline'].includes(found.state)) {
    throw Error('Unverified lifecycle presence')
  }
  return found
}

async function readTarget(records: Records, action: Action, ports: BindingPorts) {
  const pod = await records.pod(action.podId)
  if (!pod || pod.status === 'destroyed' || pod.frame.regionId !== records.command.regionId ||
      pod.revision !== action.expectedPodRevision) throw Error('Pod revision or availability changed')
  const binding = await records.bindingForPod(pod._id)
  const assigned = binding ? await records.run(binding.runId) : null
  if (binding && assigned?.status !== 'alive') throw Error('Invalid assigned occupant')
  const occupant = assigned ? await presence(ports, assigned, records.session) : null
  let actor: Run | null = null, actorPresence: Presence | null = null, previous: SpawnBinding | null = null
  if (isDeliberate(action.kind)) {
    actor = await records.activeRun(records.command.accountId)
    if (!actor || actor.actorId !== records.command.actorId) throw Error('Pod interaction actor changed')
    actorPresence = assigned?._id === actor._id ? occupant : await presence(ports, actor, records.session)
    if (actorPresence?.state !== 'online' || actorPresence.grace) throw Error('Pod interaction requires an online actor')
    previous = await records.bindingForRun(actor._id)
  }
  if (action.kind !== 'power') {
    const interaction = await ports.verifyInteraction(action, pod, actor, records.command.tick, records.session)
    if (!interaction) throw Error('Pod interaction is inaccessible or unauthorized')
    if (action.kind === 'claim' && (pod.status !== 'functional' ||
        (interaction.physicalOccupantRunId !== null && interaction.physicalOccupantRunId !== actor?._id))) {
      throw Error('Pod is nonfunctional or physically occupied')
    }
  }
  if (action.kind === 'unassign' && !binding) throw Error('Pod has no active binding')
  const previousPod = action.kind === 'claim' && previous ? await records.pod(previous.podId) : null
  if (action.kind === 'claim' && previous && !previousPod) throw Error('Previous pod missing')
  const fatal = !!binding && occupant?.state === 'offline' && action.kind !== 'power'
  return { pod, binding, assigned, occupant, actor, actorPresence, previous, previousPod, fatal }
}

function fingerprint(action: Action, target: Target) {
  return JSON.stringify([action.kind, action.podId, action.expectedPodRevision,
    target.actor?._id, target.actor?.revision, target.actorPresence?.revision,
    target.previous?._id, target.previous?.revision, target.previousPod?.revision, target.binding?._id, target.binding?.revision,
    target.assigned?._id, target.assigned?.revision, target.occupant?.state, target.occupant?.revision])
}

async function terminateBinding(records: Records, run: Run, binding: SpawnBinding, pod: PodModule, cause: DeathCause,
  ports: BindingPorts, primary: PrimaryItemCatalog) {
  const { inventory, lootId } = await stageLoot(records, run, { reason: 'death', cause, podId: pod._id },
    loot => ports.validateLoot(run, loot, records.command.tick, records.session), primary)
  return records.terminate(run, binding, pod, cause, inventory, lootId)
}

async function destroyPod(records: Records, action: Action, ports: BindingPorts, primary: PrimaryItemCatalog) {
  const { binding, assigned, fatal, pod } = await readTarget(records, action, ports)
  const released = binding && assigned ? fatal
    ? await terminateBinding(records, assigned, binding, pod, 'destroyed', ports, primary)
    : await records.release(assigned, binding, pod) : { pod }
  const changed = await records.changePod(released.pod, 'destroyed')
  return { podRevision: changed.revision, terminalRunId: fatal ? assigned!._id : null }
}

export function openPodBinding(db: Db, ports: BindingPorts, primary: PrimaryItemCatalog = PRIMARY_ITEM_CATALOG) {
  const runs = new RunPersistence(db, ports, validateCarriedStock)
  const confirmations = db.collection<Confirmation>('pod_loss_confirmations')

  function confirmationScope(context: Context, id: string) {
    requireLifecycleIds(id)
    return { _id: id, accountId: context.accountId, actorId: context.actorId, regionId: context.regionId }
  }

  return {
    /** Use within a bounded terminal ship settlement whose owner already fences the causal event. */
    stageDestruction(records: Records, requested: Omit<Action, 'kind'>) {
      return destroyPod(records, prepareAction({ ...requested, kind: 'destroyed' }), ports, primary)
    },
    prepare(context: Context, requested: Action) {
      const action = prepareAction(requested)
      if (!isDeliberate(action.kind)) throw Error('Only deliberate interactions can request confirmation')
      const id = randomUUID()
      const scope = confirmationScope(context, id)
      return runs.execute({ ...context, intent: { phase: 'prepare', action } }, async records => {
        const target = await readTarget(records, action, ports)
        if (!target.fatal) throw Error('No offline death to confirm')
        await confirmations.insertOne({ ...scope, fingerprint: fingerprint(action, target) },
          { session: records.session })
        return { confirmationId: id, offlineRunId: target.assigned!._id, outcome: 'permanent-death' as const }
      })
    },

    cancel(context: Context, id: string) {
      const scope = confirmationScope(context, id)
      return runs.execute({ ...context, intent: { phase: 'cancel', confirmationId: id } }, async records => {
        const result = await confirmations.deleteOne(scope, { session: records.session })
        if (!result.deletedCount) throw Error('Unknown or consumed pod confirmation')
        return { cancelled: true }
      })
    },

    commit(context: Context, requested: Action, confirmationId?: string) {
      const action = prepareAction(requested)
      const scope = confirmationId === undefined ? undefined : confirmationScope(context, confirmationId)
      return runs.execute({ ...context, intent: { phase: 'commit', action, ...(scope && { confirmationId }) } }, async records => {
        if (action.kind === 'destroyed') {
          if (scope) throw Error('Fresh explicit confirmation of offline death required')
          return destroyPod(records, action, ports, primary)
        }
        const target = await readTarget(records, action, ports)
        const { binding, assigned, actor, previous, previousPod, occupant } = target
        let { pod } = target
        const needsConfirmation = target.fatal && isDeliberate(action.kind)
        if (scope || needsConfirmation) {
          const saved = scope && await confirmations.findOne(scope, { session: records.session })
          if (!needsConfirmation || !saved || saved.fingerprint !== fingerprint(action, target)) {
            throw Error('Fresh explicit confirmation of offline death required')
          }
          await confirmations.deleteOne({ _id: saved._id }, { session: records.session })
        }
        if (action.kind === 'power') {
          const result = await ports.settlePower(pod, assigned && occupant
            ? { runId: assigned._id, presence: occupant.state } : null, records.command.tick, records.session)
          if (!result) throw Error('Verified simulated power tick unavailable')
          validatePodPower(result.pod)
          const planned = result.failure
          if (result.pod.podId !== pod._id || (planned && (planned.podId !== pod._id || planned.runId !== assigned?._id ||
              planned.tick !== records.command.tick.tick || result.pod.failure?.tick !== planned.tick ||
              result.pod.failure?.runId !== planned.runId || result.pod.failure?.cause !== planned.cause ||
              (planned.cause === 'wear') !== (result.pod.durability === 0))) ||
              Boolean(planned) !== (occupant?.state === 'offline' && !result.pod.operational)) {
            throw Error('Invalid simulated pod failure')
          }
          if (planned && binding && assigned) {
            pod = (await terminateBinding(records, assigned, binding, pod, planned.cause, ports, primary)).pod
          }
          const changed = await records.changePod(pod, result.pod.operational ? 'functional' : 'disabled', result.pod)
          return { podRevision: changed.revision, terminalRunId: planned?.runId ?? null }
        }
        if (action.kind === 'claim' && actor && assigned?._id === actor._id) {
          return { bindingId: binding!._id, podRevision: pod.revision, terminalRunId: null }
        }
        if (binding && assigned) {
          if (target.fatal) {
            const cause = action.kind === 'claim' ? 'reassigned' : action.kind === 'dismantle' ? 'dismantled' :
              'unassigned'
            pod = (await terminateBinding(records, assigned, binding, pod, cause, ports, primary)).pod
          } else {
            pod = (await records.release(assigned, binding, pod)).pod
          }
        }
        const terminalRunId = target.fatal ? assigned!._id : null
        if (action.kind === 'claim' && actor) {
          let claimant = actor
          if (previous && previousPod) claimant = (await records.release(actor, previous, previousPod)).run
          const committed = await records.bind(claimant, pod)
          return { bindingId: committed._id, podRevision: pod.revision + 1, terminalRunId }
        }
        if (action.kind === 'dismantle') pod = await records.changePod(pod, 'destroyed')
        return { podRevision: pod.revision, terminalRunId }
      })
    },
  }
}
