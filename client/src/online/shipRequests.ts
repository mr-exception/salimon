import type { GameplayResult, LifecycleIntent } from '../../../core/src/gameplay-network/protocol.ts'
import type { OwnState, PanelServer } from './panelServer.ts'

/** Requests that name the load the player saw. */
export type ShipIntent = Extract<LifecycleIntent, { readonly carriedRevision: string }>

export interface RequestProgress {
  /** `unanswered` may or may not have happened. Repeating it with its operation ID reports the first outcome. */
  readonly phase: 'idle' | 'waiting' | 'unanswered' | 'done' | 'refused'
  readonly message: string
}

export interface PanelState extends RequestProgress {
  readonly self: OwnState | undefined
  readonly live: boolean
  /** Why nothing can be requested now. */
  readonly blocked: string | undefined
}

interface Pending {
  readonly characterId: string
  readonly intent: ShipIntent
  readonly operationId: string
  readonly done: string
  /** The load after an accepted request. The panels wait until a snapshot shows it. */
  readonly settledRevision?: bigint
}

const idle: RequestProgress = { phase: 'idle', message: '' }

function blockedReason({ live, self }: PanelServer, phase: RequestProgress['phase']) {
  if (!live) return 'Connection lost. Waiting for the server.'
  if (!self) return 'Your character is not in the world.'
  if (phase === 'waiting') return 'Waiting for the server.'
  if (phase === 'unanswered') return 'The last request has no answer yet.'
  if (self.vitals?.fatigue === 0) return 'You are too exhausted to work. Rest first.'
  return undefined
}

/** Sends one panel request at a time. Panels only ever show what the server committed. */
export class ShipRequests {
  #progress = idle
  #pending: Pending | undefined
  #live: boolean
  #state: PanelState
  readonly #server: PanelServer
  readonly #newId: () => string
  readonly #listeners = new Set<() => void>()

  constructor(server: PanelServer, newId: () => string = () => crypto.randomUUID()) {
    this.#server = server
    this.#newId = newId
    this.#live = server.live
    this.#state = this.#read()
    server.subscribe(() => this.#observe())
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }
  /** Keeps its identity until something changes. */
  readonly state = () => this.#state

  /** `denial` is a refusal that the panel already knows. The server decides everything else. */
  send(intent: ShipIntent, done: string, denial?: string) {
    const { self } = this.#server
    if (this.#state.blocked || !self) return
    if (denial) { this.#show({ phase: 'refused', message: denial }); return }
    this.#pending = { characterId: self.characterId, intent, operationId: this.#newId(), done }
    this.#ask()
  }

  /** Ask for the outcome of an unanswered request. It can never happen twice. */
  retry() {
    const { live, self } = this.#server
    if (this.#progress.phase === 'unanswered' && live && self?.characterId === this.#pending!.characterId) this.#ask()
  }

  /** Forget a shown outcome. An open request stays. */
  clear() {
    if (!this.#pending && this.#progress !== idle) this.#show(idle)
  }

  #ask() {
    const asked = this.#pending!
    this.#show({ phase: 'waiting', message: 'Waiting for the server.' })
    const unanswered = () => {
      if (this.#pending === asked) this.#show({ phase: 'unanswered', message: 'No answer from the server yet. The request may or may not have happened.' })
    }
    this.#server.request(asked.intent, asked.operationId).then(({ status, result }) => {
      if (this.#pending !== asked) return
      if (status === 'unavailable') unanswered()
      else if (status === 'accepted') this.#accept(asked, result)
      else this.#finish({ phase: 'refused', message: this.#refusal(asked.intent) })
    }, unanswered)
  }

  #accept(asked: Pending, result: GameplayResult | undefined) {
    const revision = result?.carriedRevision
    if (typeof revision !== 'string') { this.#finish({ phase: 'done', message: asked.done }); return }
    this.#pending = { ...asked, settledRevision: BigInt(revision) }
    this.#observe()
  }

  /** Receipts carry no reason, so only a changed load or ship can be told apart. */
  #refusal(intent: ShipIntent) {
    const { cargo, ship, storage } = this.#server.self ?? {}
    const store = 'containerId' in intent ? storage?.find(({ id }) => id === intent.containerId) : undefined
    const changed = cargo && cargo.revision !== intent.carriedRevision ||
      'shipRevision' in intent && ship && ship.revision !== intent.shipRevision ||
      'storedRevision' in intent && store && store.revision !== intent.storedRevision
    return changed ? 'Refused, because the contents changed first. Nothing else happened. Check them and try again.'
      : 'The server refused this. Nothing changed. Check that you stand close enough and try again.'
  }

  #finish(progress: RequestProgress) {
    this.#pending = undefined
    this.#show(progress)
  }

  #observe() {
    const { live, self } = this.#server
    const resumed = live && !this.#live
    this.#live = live
    const pending = this.#pending
    if (pending && live && self) {
      if (self.characterId !== pending.characterId) {
        this.#finish({ phase: 'refused', message: 'You control another character now. The last request belonged to the previous one.' })
        return
      }
      if (pending.settledRevision !== undefined && (!self.cargo || BigInt(self.cargo.revision) >= pending.settledRevision)) {
        this.#finish({ phase: 'done', message: pending.done })
        return
      }
      if (resumed && this.#progress.phase === 'unanswered') { this.#ask(); return }
    }
    this.#publish()
  }

  #show(progress: RequestProgress) {
    this.#progress = progress
    this.#publish()
  }

  #read(): PanelState {
    return { ...this.#progress, self: this.#server.self, live: this.#server.live, blocked: blockedReason(this.#server, this.#progress.phase) }
  }

  #publish() {
    this.#state = this.#read()
    for (const listener of this.#listeners) listener()
  }
}
