import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, CreateIndexesOptions, Db, Document, IndexSpecification } from 'mongodb'
import { createIndex } from '../indexes'
import { validatePodPower, type PodPowerState } from './pod-power'
import { nonnegative, shipKey, shipTransaction, verifyShipTick, type LiveTick } from '../ship/ship-custody'
import type { PodUpgrade } from '../ship/live-pod'
import type { SurvivalState } from '../survival/survival'

type Vector3 = readonly [number, number, number]

interface FramePosition {
  readonly version: 1
  readonly regionId: string
  readonly supportId: string
  readonly position: Vector3
}

export type LifecycleFrame = FramePosition & (
  { readonly kind: 'planet-fixed' | 'ship-local' | 'station-local' | 'wreck-local' } |
  { readonly kind: 'open-space'; readonly velocity: Vector3; readonly angularVelocity: Vector3;
    readonly orientation: readonly [number, number, number, number]; readonly gravityModelId: string }
)

function finiteVector(value: unknown, length: number): value is readonly number[] {
  return Array.isArray(value) && value.length === length && [...value].every(Number.isFinite)
}

export function assertLifecycleFrame(frame: LifecycleFrame) {
  if (!frame || frame.version !== 1 || !finiteVector(frame.position, 3)) throw Error('Invalid lifecycle frame')
  requireLifecycleIds(frame.regionId)
  if (frame.kind === 'planet-fixed') {
    requireLifecyclePlanetId(frame.supportId)
    return
  }
  requireLifecycleIds(frame.supportId)
  if (frame.kind === 'ship-local' || frame.kind === 'station-local' || frame.kind === 'wreck-local') return
  if (frame.kind !== 'open-space' || !finiteVector(frame.velocity, 3) ||
      !finiteVector(frame.angularVelocity, 3) || !finiteVector(frame.orientation, 4) ||
      Math.abs(Math.hypot(...frame.orientation) - 1) > 1e-10) throw Error('Invalid lifecycle frame')
  requireLifecycleIds(frame.gravityModelId)
}

export interface CharacterRun<Inventory extends Document> {
  readonly _id: string
  readonly version: 1
  readonly accountId: string
  readonly actorId: string
  readonly ownedShipId: string
  readonly status: 'alive' | 'dead'
  readonly revision: number
  readonly frame: LifecycleFrame
  /** Condition when the character last left the live world. */
  readonly vitals?: SurvivalState
  /** Exposure meters at that time. Nothing recovers or builds up out of the world. */
  readonly exposure?: { readonly radiation: string; readonly poison: string }
  /** Universe tick at which the character last lost health, as of its latest exit. */
  readonly damagedAt?: string
  readonly carried: { readonly regionId: string; readonly shipId: string; readonly revision: number; readonly inventory: Inventory }
}

export interface PodModule {
  readonly _id: string
  readonly version: 1
  readonly shipId: string
  readonly frame: LifecycleFrame
  readonly status: 'functional' | 'disabled' | 'destroyed'
  /** Current while its ship is not live. The owner of a live ship runs the pod and commits it here. */
  readonly power?: PodPowerState
  readonly upgrade?: PodUpgrade
  readonly revision: number
}

export interface SpawnBinding {
  readonly _id: string
  readonly version: 1
  readonly runId: string
  readonly podId: string
  readonly revision: number
  readonly active: boolean
}

export type DeathCause = 'reassigned' | 'unassigned' | 'destroyed' | 'dismantled' | 'power' | 'wear' | 'unsafe-logout' |
  'hazard' | 'combat' | 'starvation' | 'crash'

export interface TerminalOutcome {
  readonly _id: string
  readonly version: 1
  readonly cause: DeathCause
  readonly podId?: string
  readonly tick: LiveTick
  readonly revision: number
  readonly lootId?: string
}

export interface LifecycleCommand<Intent extends Document> {
  readonly operationId: string
  readonly accountId: string
  readonly actorId: string
  readonly regionId: string
  readonly tick: LiveTick
  readonly intent: Intent
}

interface Receipt<Intent extends Document, Result extends Document> {
  readonly _id: string
  readonly version: 1
  readonly command: LifecycleCommand<Intent>
  readonly result: Result
  /** MongoDB removes the receipt at this time. Its lasting facts have records of their own. Only receipts of a region owner
   * have it: that owner never lets an operation name execute again after its retry period. */
  readonly removeAt?: Date
}

/** How long a player can ask again for the outcome of a committed operation. */
const receiptRetentionMs = 7 * 86_400_000

interface ShipOwnership {
  readonly _id: string
  readonly version: 1
  readonly runId: string
}

export interface LifecycleAuthority {
  // Resolve the authenticated actor and lock mutable owner/session facts using this transaction.
  authorize(command: LifecycleCommand<Document>, session: ClientSession): Promise<boolean>
  // Optional owner coordination for a previous binding or recoverable anchor in another region.
  authorizeRelatedRegion?(regionId: string, command: LifecycleCommand<Document>, session: ClientSession): Promise<boolean>
  validateFrame(frame: LifecycleFrame, tick: LiveTick, session: ClientSession): Promise<boolean>
  /** A pod record as the region owner runs it at this tick. */
  livePod?(pod: PodModule): PodModule
  /** Join the region owner's already fenced transaction. Its owner commits, retries and acknowledges. */
  transaction?(): ClientSession | undefined
}

const schemaId = 'character-lifecycle-v1'

const lifecycleIndexes: readonly [collection: string, key: IndexSpecification, options: CreateIndexesOptions][] = [
  ['characters', { accountId: 1 }, { name: 'v1_living_account', unique: true, partialFilterExpression: { version: 1, status: 'alive' } }],
  ['characters', { accountId: 1, status: 1 }, { name: 'v1_run_history' }],
  ['spawn_bindings', { runId: 1 }, { name: 'v1_active_run', unique: true, partialFilterExpression: { active: true } }],
  ['spawn_bindings', { podId: 1 }, { name: 'v1_active_pod', unique: true, partialFilterExpression: { active: true } }],
  ['character_ship_ownership', { runId: 1 }, { name: 'v1_owned_ship', unique: true }],
  ['pod_loss_confirmations', { accountId: 1, actorId: 1 }, { name: 'v1_confirmation_owner' }],
  ['stasis_pods', { shipId: 1 }, { name: 'v1_ship_modules' }],
  ['character_operation_receipts', { removeAt: 1 }, { name: 'v2_receipt_removal', expireAfterSeconds: 0 }],
  ['safe_logout_confirmations', { runId: 1 }, { name: 'v1_logout_run' }],
  ['transfer_invitations', { verifier: 1 }, { name: 'v1_transfer_verifier', unique: true }],
  ['transfer_invitations', { 'proposal.hostRunId': 1, 'proposal.expiresAt': 1 }, { name: 'v1_transfer_host_proposals' }],
]

/** Additive and idempotent. Existing indexes are never dropped or changed. */
export async function applyLifecycleIndexes(db: Db, signal?: AbortSignal) {
  for (const name of ['character_terminal_outcomes', 'character_operation_receipts', 'character_loot_outcomes',
    'presence_records', 'ship_terminal_outcomes', 'wreck_custody', 'transfer_guess_limits']) {
    signal?.throwIfAborted()
    await db.createCollection(name)
  }
  for (const [collection, key, options] of lifecycleIndexes) await createIndex(db.collection(collection), key, options, signal)
  signal?.throwIfAborted()
  await db.collection<{ _id: string }>('lifecycle_schema').updateOne({ _id: schemaId },
    { $setOnInsert: { _id: schemaId } }, { upsert: true, writeConcern: shipTransaction.writeConcern })
}

export function requireLifecycleIds(...ids: string[]) {
  if (ids.some(id => typeof id !== 'string' || !/^[A-Za-z0-9:_-]{1,128}$/.test(id))) {
    throw Error('Invalid lifecycle identity')
  }
}

export function requireLifecyclePlanetId(id: string) {
  // Published fictional bodies retain their permanent dotted catalog identifiers.
  if (typeof id === 'string' && id.length <= 128 && /^salimon-fiction:[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(id)) return
  requireLifecycleIds(id)
}

function nextRevision(revision: number) {
  if (!nonnegative(revision) || revision === Number.MAX_SAFE_INTEGER) throw Error('Invalid lifecycle revision')
  return revision + 1
}

export class RunPersistence<Inventory extends Document> {
  constructor(private readonly db: Db, private readonly authority: LifecycleAuthority,
    private readonly validateInventory: (inventory: Readonly<Inventory>) => void) {}

  history(accountId: string) {
    requireLifecycleIds(accountId)
    return this.db.collection<CharacterRun<Inventory>>('characters').find({ version: 1, accountId }).toArray()
  }

  historicalShip(runId: string) {
    requireLifecycleIds(runId)
    return this.db.collection<ShipOwnership>('character_ship_ownership').findOne({ runId })
  }

  /**
   * The caller is an internal lifecycle owner. Work can be retried by MongoDB and may only perform
   * transactional writes. Return the canonical result after majority-journaled acknowledgement.
   */
  execute<Intent extends Document, Result extends Document>(requested: LifecycleCommand<Intent>,
    work: (records: RunTransaction<Inventory>, command: LifecycleCommand<Intent>) => Promise<Result>): Promise<Result> {
    const command = structuredClone(requested)
    requireLifecycleIds(command.accountId, command.actorId, command.regionId, command.operationId)
    verifyShipTick(command.tick)
    const id = shipKey(command.accountId, command.operationId)
    const joined = this.authority.transaction?.()
    const commit = async (session: ClientSession) => {
      if (!await this.db.collection<{ _id: string }>('lifecycle_schema').findOne({ _id: schemaId }, { session })) {
        throw Object.assign(Error('Character lifecycle indexes require migration'), { code: 'SCHEMA_OUTDATED' })
      }
      if (!await this.authority.authorize(command, session)) throw Error('Lifecycle operation not authorized')
      const receipts = this.db.collection<Receipt<Intent, Result>>('character_operation_receipts')
      const previous = await receipts.findOne({ _id: id }, { session })
      if (previous) {
        const saved = previous.command
        if (saved.actorId !== command.actorId || saved.regionId !== command.regionId ||
            !isDeepStrictEqual(saved.intent, command.intent)) throw Error('Lifecycle operation ID conflicts with committed intent')
        return previous.result
      }
      const records = new RunTransaction(this.db, session, command, this.authority, this.validateInventory)
      const result = await work(records, command)
      await receipts.insertOne({ _id: id, version: 1, command, result,
        ...(joined && { removeAt: new Date(Date.now() + receiptRetentionMs) }) }, { session })
      return result
    }
    if (joined) {
      if (!joined.inTransaction()) throw Error('Joined lifecycle operation requires a transaction')
      return commit(joined)
    }
    return this.db.client.withSession(session => session.withTransaction(() => commit(session), shipTransaction))
  }
}

export class RunTransaction<Inventory extends Document> {
  constructor(readonly db: Db, private readonly transaction: ClientSession, readonly command: LifecycleCommand<Document>,
    private readonly authority: LifecycleAuthority, private readonly validateInventory: (inventory: Readonly<Inventory>) => void) {}

  get session() {
    if (!this.transaction.inTransaction()) throw Error('Character lifecycle requires a transaction')
    return this.transaction
  }

  private get runs() { return this.db.collection<CharacterRun<Inventory>>('characters') }
  private get pods() { return this.db.collection<PodModule>('stasis_pods') }
  private get bindings() { return this.db.collection<SpawnBinding>('spawn_bindings') }

  async verifyFrame(frame: LifecycleFrame, allowRelatedRegion = false) {
    assertLifecycleFrame(frame)
    if (!allowRelatedRegion && frame.regionId !== this.command.regionId) throw Error('Invalid lifecycle frame')
    await this.verifyRegion(frame.regionId)
    if (!await this.authority.validateFrame(frame, this.command.tick, this.session)) throw Error('Unverified lifecycle frame')
  }

  run(id: string) { return this.runs.findOne({ _id: id, version: 1 }, { session: this.session }) }
  async pod(id: string) {
    const pod = await this.pods.findOne({ _id: id, version: 1 }, { session: this.session })
    return pod && (this.authority.livePod?.(pod) ?? pod)
  }
  activeRun(accountId: string) { return this.runs.findOne({ accountId, version: 1, status: 'alive' }, { session: this.session }) }
  bindingForRun(runId: string) { return this.bindings.findOne({ runId, active: true }, { session: this.session }) }
  bindingForPod(podId: string) { return this.bindings.findOne({ podId, active: true }, { session: this.session }) }
  terminalOutcome(runId: string) {
    return this.db.collection<TerminalOutcome>('character_terminal_outcomes').findOne({ _id: runId }, { session: this.session })
  }

  async setFrame(run: CharacterRun<Inventory>, frame: LifecycleFrame) {
    await this.verifyFrame(frame, true)
    return this.advanceRun(run, { frame })
  }

  async replaceCarried(run: CharacterRun<Inventory>, inventory: Inventory, frame: LifecycleFrame) {
    this.validateInventory(inventory)
    await this.verifyFrame(frame, true)
    return this.advanceRun(run, { inventory, frame })
  }

  async createRun(input: { id: string; ownedShipId: string; frame: LifecycleFrame; inventory: Inventory }) {
    const { accountId, actorId, regionId } = this.command
    const { id, ownedShipId, frame, inventory } = input
    requireLifecycleIds(id, ownedShipId)
    if (new Set([id, accountId, ownedShipId]).size !== 3) throw Error('Run, account and ship identities must be distinct')
    await this.verifyFrame(frame)
    this.validateInventory(inventory)
    if (await this.activeRun(accountId)) throw Error('Account already has a living run')
    const run: CharacterRun<Inventory> = { _id: id, version: 1, accountId, actorId, ownedShipId, status: 'alive', revision: 0,
      frame, carried: { shipId: ownedShipId, regionId, inventory, revision: 0 } }
    await this.runs.insertOne(run, { session: this.session })
    await this.db.collection<ShipOwnership>('character_ship_ownership').insertOne(
      { _id: ownedShipId, version: 1, runId: id }, { session: this.session })
    return run
  }

  async createPod(id: string, shipId: string, frame: LifecycleFrame, power?: PodPowerState) {
    requireLifecycleIds(id, shipId)
    await this.verifyFrame(frame)
    if (frame.kind !== 'ship-local' || frame.supportId !== shipId || id === shipId) throw Error('Invalid pod support')
    if (power) {
      validatePodPower(power)
      if (id !== power.podId || !power.operational || power.failure) throw Error('Invalid new pod power state')
    }
    const pod: PodModule = { _id: id, version: 1, shipId, frame, status: 'functional', revision: 0, ...(power && { power }) }
    await this.pods.insertOne(pod, { session: this.session })
    return pod
  }

  async changePod(pod: PodModule, status: PodModule['status'], power?: PodPowerState) {
    if (pod.status === 'destroyed') throw Error('Pod is terminal')
    await this.verifyRegion(pod.frame.regionId)
    if (power) {
      validatePodPower(power)
      if (power.podId !== pod._id) throw Error('Invalid pod power identity')
    }
    const revision = nextRevision(pod.revision)
    const result = await this.pods.updateOne({ _id: pod._id, version: 1, revision: pod.revision, status: pod.status },
      { $set: { status, revision, ...(power && { power }) } }, { session: this.session })
    if (result.modifiedCount !== 1) throw Error('Pod revision changed')
    return { ...pod, status, revision, ...(power && { power }) }
  }

  async release(run: CharacterRun<Inventory>, binding: SpawnBinding, pod: PodModule) {
    if (binding.runId !== run._id || binding.podId !== pod._id) throw Error('Binding subject changed')
    const advanced = await this.advanceRun(run)
    const revision = nextRevision(binding.revision)
    const changed = await this.bindings.updateOne({ _id: binding._id, version: 1, revision: binding.revision,
      runId: run._id, podId: pod._id, active: true }, { $set: { active: false, revision } }, { session: this.session })
    if (!changed.modifiedCount) throw Error('Binding revision changed')
    return { run: advanced, pod: await this.changePod(pod, pod.status) }
  }

  async bind(run: CharacterRun<Inventory>, pod: PodModule) {
    if (run.accountId !== this.command.accountId || run.actorId !== this.command.actorId) throw Error('Wrong lifecycle actor')
    if (pod.status !== 'functional') throw Error('Pod is not functional')
    if (await this.bindingForRun(run._id) || await this.bindingForPod(pod._id)) throw Error('Active binding already exists')
    const advanced = await this.advanceRun(run)
    await this.changePod(pod, pod.status)
    const binding: SpawnBinding = { _id: shipKey(run._id, String(advanced.revision)), version: 1,
      runId: run._id, podId: pod._id, revision: 0, active: true }
    await this.bindings.insertOne(binding, { session: this.session })
    return binding
  }

  async terminate(run: CharacterRun<Inventory>, binding: SpawnBinding, pod: PodModule, cause: DeathCause,
    inventory: Inventory, lootId?: string) {
    const released = await this.release(run, binding, pod)
    const outcome = await this.commitTerminal(released.run, cause, inventory, lootId, pod._id)
    return { outcome, pod: released.pod }
  }

  async commitTerminal(run: CharacterRun<Inventory>, cause: DeathCause, inventory: Inventory,
    lootId?: string, podId?: string, frame?: LifecycleFrame) {
    if (lootId !== undefined) requireLifecycleIds(lootId)
    if (podId !== undefined) requireLifecycleIds(podId)
    if (await this.bindingForRun(run._id)) throw Error('Terminal run still has an active binding')
    this.validateInventory(inventory)
    if (frame) await this.verifyFrame(frame, true)
    const { revision } = await this.advanceRun(run, { inventory, frame, terminal: true })
    const outcome: TerminalOutcome = { _id: run._id, version: 1, cause, ...(podId === undefined ? {} : { podId }),
      tick: this.command.tick, revision, ...(lootId === undefined ? {} : { lootId }) }
    await this.db.collection<TerminalOutcome>('character_terminal_outcomes').insertOne(outcome, { session: this.session })
    return outcome
  }

  private async verifyRegion(regionId: string) {
    if (regionId !== this.command.regionId &&
        !await this.authority.authorizeRelatedRegion?.(regionId, this.command, this.session)) {
      throw Error('Related region owner not authorized')
    }
  }

  private async advanceRun(run: CharacterRun<Inventory>,
    { inventory, terminal = false, frame = run.frame }: { inventory?: Inventory; terminal?: boolean; frame?: LifecycleFrame } = {}) {
    const revision = nextRevision(run.revision)
    const status = terminal ? 'dead' : 'alive'
    const movesCarried = inventory !== undefined || frame.regionId !== run.carried.regionId
    const carried = movesCarried ? { ...run.carried, regionId: frame.regionId,
      inventory: inventory ?? run.carried.inventory, revision: nextRevision(run.carried.revision) } : run.carried
    const result = await this.runs.updateOne({ _id: run._id, version: 1, accountId: run.accountId,
      actorId: run.actorId, status: 'alive', revision: run.revision,
      ...(movesCarried && { 'carried.revision': run.carried.revision }) },
    { $set: { status, revision, frame, ...(movesCarried && { carried }) } }, { session: this.session })
    if (result.modifiedCount !== 1) throw Error('Living run revision changed')
    return { ...run, status, revision, frame, carried } as CharacterRun<Inventory>
  }
}
