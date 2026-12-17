import type { ClientSession, Db, Document } from 'mongodb'
import { CharacterCustody, type CharacterBinding } from './character-custody'

type Machine = 'fabricator' | 'bench'
type Intent =
  | { readonly kind: 'start'; readonly machine: Machine; readonly recipeId: string }
  | { readonly kind: 'claim'; readonly machine: Machine; readonly jobId: number }

export interface ShipCommand {
  readonly operationId: string
  readonly expectedRevision: number
  readonly intent: Intent
}

interface LiveTick {
  readonly fence: number
  readonly tick: string
}

interface Ship<State extends Document> {
  readonly _id: string
  readonly regionId: string
  readonly shipId: string
  readonly revision: number
  readonly watermark: number
  readonly containers: readonly { readonly id: string; readonly shipId: string }[]
  readonly craftingGrants: readonly { readonly actorId: string; readonly containerIds: readonly string[] }[]
  readonly state: State
}

interface Access {
  readonly actorId: string
  readonly shipId: string
  readonly authorizedContainerIds: readonly string[]
}

interface Receipt {
  readonly _id: string
  readonly actorId: string
  readonly characterId?: string
  readonly shipId: string
  readonly regionId: string
  readonly command: ShipCommand
  readonly tick: string
  readonly fence: number
  readonly revision: number
  readonly sequence: number
}

type OwnerPorts<State extends Document, Tick extends LiveTick, Inventory extends Document> = {
  // Resolve a server session in the transaction. The provider must fence mutable admission facts.
  readonly resolveSession: (sessionId: string, session: ClientSession) =>
    Promise<{ readonly actorId: string; readonly shipId: string; readonly characterId?: string; readonly regionId?: string } | null>
  // Both checks use the same authoritative head. The write form must participate in this transaction.
  readonly checkTick: (regionId: string, tick: Tick, session: ClientSession, mode: 'read' | 'write') => Promise<boolean>
} & ({
  readonly characterCustody?: never
  // Pure trusted handler. Mongo can retry the transaction, so the handler cannot publish or perform I/O.
  readonly transition: (state: Readonly<State>, intent: Intent, access: Access, tick: Tick) => State
} | {
  readonly transition?: never
  readonly characterCustody: {
    readonly validateInventory: (inventory: Readonly<Inventory>) => void
    // The trusted owner validates live reach and fences mutable presence/session facts.
    readonly authorizeInteraction: (binding: CharacterBinding, intent: Intent, tick: Tick, session: ClientSession) => Promise<boolean>
    readonly transition: (state: Readonly<State>, inventory: Readonly<Inventory>, intent: Intent,
      access: Access, tick: Tick) => { readonly state: State; readonly inventory: Inventory }
  }
})

interface Pending {
  readonly sessionId: string
  readonly actorId: string
  readonly character?: { readonly id: string; readonly revision: number }
  readonly shipId: string
  readonly command: ShipCommand
  readonly fence: number
}

const tx = { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority', journal: true } } as const
const key = (...ids: string[]) => JSON.stringify(ids)
const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0
const intentKey = (intent: Intent) => intent.kind === 'start'
  ? key(intent.kind, intent.machine, intent.recipeId)
  : key(intent.kind, intent.machine, String(intent.jobId))

function prepare(command: ShipCommand): ShipCommand {
  const { operationId, expectedRevision, intent } = command
  if (typeof operationId !== 'string' || !/^[A-Za-z0-9:_-]{1,128}$/.test(operationId) || !nonnegative(expectedRevision) ||
      !intent || (intent.machine !== 'fabricator' && intent.machine !== 'bench') ||
      !(intent.kind === 'start' && typeof intent.recipeId === 'string' && intent.recipeId.length > 0 && intent.recipeId.length <= 128 ||
        intent.kind === 'claim' && Number.isSafeInteger(intent.jobId) && intent.jobId > 0)) throw Error('Invalid ship command')
  const { kind, machine } = intent
  return { operationId, expectedRevision, intent: kind === 'start'
    ? { kind, machine, recipeId: intent.recipeId }
    : { kind, machine, jobId: intent.jobId } }
}

/** Internal fixed-step owner boundary. No scheduler, transport or public admission is installed here. */
export class ShipCommandBoundary<State extends Document, Tick extends LiveTick, Inventory extends Document = Document> {
  private readonly pending: Pending[] = []
  private processing = false

  private readonly characters?: CharacterCustody<Inventory>

  constructor(private readonly db: Db, private readonly regionId: string, private readonly ports: OwnerPorts<State, Tick, Inventory>) {
    if (ports.characterCustody) this.characters = new CharacterCustody(db, ports.characterCustody.validateInventory)
  }

  async admit(sessionId: string, requested: ShipCommand, supplied: Tick): Promise<'queued' | Receipt> {
    const command = prepare(requested), tick = structuredClone(supplied)
    const result = await this.db.client.withSession(session => session.withTransaction(async () => {
      await this.verify(tick, session, 'read')
      const { ship, access, carried } = await this.authorize(sessionId, command, tick, session)
      const receipt = await this.receipt(ship, access.actorId, carried?.binding.characterId, command, session)
      if (receipt) return receipt
      if (ship.revision !== command.expectedRevision) throw Error('Stale ship revision')
      return { sessionId, actorId: access.actorId, shipId: access.shipId, command, fence: tick.fence,
        character: carried && { id: carried.binding.characterId, revision: carried.stock.revision } }
    }, tx))
    if ('sequence' in result) return result
    if (this.pending.length >= 64) throw Error('Ship command queue full')
    this.pending.push(result)
    return 'queued'
  }

  /** Called by the region owner at a verified tick. The caller may retry an uncertain result by operation ID. */
  async commitNext(supplied: Tick): Promise<Receipt | undefined> {
    if (this.processing) throw Error('Ship command publication in progress')
    const pending = this.pending.shift()
    if (!pending) return undefined
    this.processing = true
    try {
      const tick = structuredClone(supplied)
      if (pending.fence !== tick.fence) throw Error('Ship command owner fence changed')
      return await this.db.client.withSession(session => session.withTransaction(async () => {
        await this.verify(tick, session, 'read')
        const { command } = pending
        const { ship, access, carried } = await this.authorize(pending.sessionId, command, tick, session, pending)
        const committed = await this.receipt(ship, access.actorId, carried?.binding.characterId, command, session)
        if (committed) return committed
        if (ship.revision !== command.expectedRevision) throw Error('Stale ship revision')
        if (carried?.stock.revision !== pending.character?.revision) throw Error('Stale character inventory revision')
        await this.verify(tick, session, 'write')
        const sequence = await this.db.collection<{ _id: string; sequence: number }>('ship_operation_sequences')
          .findOneAndUpdate({ _id: this.regionId, sequence: { $gte: 0, $lt: Number.MAX_SAFE_INTEGER } },
            { $inc: { sequence: 1 } }, { session, returnDocument: 'after' })
        const revision = ship.revision + 1
        if (!sequence || !nonnegative(sequence.sequence) || sequence.sequence <= ship.watermark || !nonnegative(revision)) {
          throw Error('Invalid ship commit watermark')
        }
        let state: State
        if (this.ports.characterCustody) {
          if (!carried || !this.characters) throw Error('Character custody is required')
          const proposal = this.ports.characterCustody.transition(ship.state, carried.stock.inventory, command.intent, access, tick)
          await this.characters.replace(carried.binding, carried.stock.revision, proposal.inventory, session)
          state = proposal.state
        } else {
          state = this.ports.transition(ship.state, command.intent, access, tick)
        }
        const replaced = await this.ships.updateOne({ _id: ship._id, regionId: this.regionId, revision: ship.revision,
          watermark: ship.watermark }, { $set: { state, revision, watermark: sequence.sequence } }, { session })
        if (replaced.modifiedCount !== 1) throw Error('Ship custody changed')
        const receipt = { _id: key(this.regionId, ship.shipId, command.operationId), actorId: access.actorId,
          ...(carried && { characterId: carried.binding.characterId }), shipId: ship.shipId, regionId: this.regionId, command, tick: tick.tick, fence: tick.fence,
          revision, sequence: sequence.sequence }
        await this.operations.insertOne(receipt, { session })
        return receipt
      }, tx))
    } finally {
      this.processing = false
    }
  }

  private get ships() { return this.db.collection<Ship<State>>('ship_custody') }
  private get operations() { return this.db.collection<Receipt>('ship_operation_receipts') }

  private async verify(tick: Tick, session: ClientSession, mode: 'read' | 'write') {
    if (!nonnegative(tick.fence) || tick.fence === 0 || !/^(0|[1-9][0-9]{0,39})$/.test(tick.tick) ||
        !await this.ports.checkTick(this.regionId, tick, session, mode)) throw Error('Unverified ship owner or tick')
  }

  private async authorize(sessionId: string, command: ShipCommand, tick: Tick, session: ClientSession, pending?: Pending) {
    const actor = await this.ports.resolveSession(sessionId, session)
    if (!actor) throw Error('Ship command not authorized')
    const characterId = this.ports.characterCustody ? actor.characterId : undefined
    if (pending && (actor.actorId !== pending.actorId || actor.shipId !== pending.shipId || characterId !== pending.character?.id)) {
      throw Error('Ship command binding changed')
    }
    if (this.ports.characterCustody && (!characterId || actor.regionId !== this.regionId)) throw Error('Character command not authorized')
    const ship = await this.ships.findOne({ _id: key(this.regionId, actor.shipId), regionId: this.regionId, shipId: actor.shipId }, { session })
    const grant = ship?.craftingGrants.find(entry => entry.actorId === actor.actorId)
    if (!ship || !grant || grant.containerIds.some(id => !ship.containers.some(container => container.id === id &&
      container.shipId === ship.shipId))) throw Error('Ship command not authorized')
    if (!nonnegative(ship.revision) || !nonnegative(ship.watermark)) throw Error('Invalid ship custody')
    let carried: { binding: CharacterBinding; stock: Awaited<ReturnType<CharacterCustody<Inventory>['read']>> } | undefined
    if (this.ports.characterCustody) {
      if (!characterId || !this.characters) throw Error('Character command not authorized')
      const binding = { characterId, actorId: actor.actorId, shipId: ship.shipId, regionId: this.regionId }
      if (!await this.ports.characterCustody.authorizeInteraction(binding, command.intent, tick, session)) {
        throw Error('Character interaction not authorized')
      }
      carried = { binding, stock: await this.characters.read(binding, session) }
    }
    return { ship, carried, access: { actorId: actor.actorId, shipId: ship.shipId, authorizedContainerIds: [...grant.containerIds] } }
  }

  private async receipt(ship: Ship<State>, actorId: string, characterId: string | undefined, command: ShipCommand, session: ClientSession) {
    const found = await this.operations.findOne({ _id: key(this.regionId, ship.shipId, command.operationId) }, { session })
    if (found && (found.actorId !== actorId || found.characterId !== characterId || found.command.expectedRevision !== command.expectedRevision ||
        intentKey(found.command.intent) !== intentKey(command.intent))) throw Error('Ship operation ID conflicts with committed intent')
    if (found && (found.regionId !== this.regionId || found.shipId !== ship.shipId ||
        found.sequence > ship.watermark || found.revision > ship.revision)) throw Error('Unverified ship operation receipt')
    return found
  }
}
