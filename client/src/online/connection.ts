import {
  decodeGameplayMessage, encodeGameplayCommand, gameplayPath, gameplaySubprotocol, gameplayVersion, unsupportedVersion,
  type GameplayIntent, type GameplayMessage,
} from '../../../core/src/gameplay-network/protocol.ts'
import { report } from '../clientLog.ts'
import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { groundOf } from './notebook.ts'
import type { PodBinding, QuickIntent } from './panelServer.ts'
import { describeWorld } from './worlds.ts'
import { aboardScout, partnersOf, readSnapshot, type OnlineView } from './world.ts'

export type Receipt = Extract<GameplayMessage, { kind: 'receipt' }>

/** What the account may do right now, as Core sees it. */
export type SessionState = 'eligible' | 'ineligible' | 'anonymous' | 'unavailable'

export type OnlineStatus =
  /** `returning` marks a character that this page already played. */
  | { readonly kind: 'connecting'; readonly returning: boolean }
  | { readonly kind: 'offline'; readonly returning: boolean; readonly retryAtMs: number }
  /** The account has no living character. `cause` names how the previous one died. */
  | { readonly kind: 'no-character'; readonly cause?: string }
  | { readonly kind: 'live' }
  /** Nothing reconnects by itself from here. */
  | { readonly kind: 'ended'; readonly reason: 'anonymous' | 'ineligible' | 'replaced' | 'incompatible' | 'left' | 'asleep' }

/** Requests after which the character is gone from the world. */
type ExitIntent = { readonly kind: 'leave' } | { readonly kind: 'confirm-logout'; readonly confirmationId: string }

type Socket = Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose' | 'onerror'>

interface ConnectionOptions {
  /** Exact HTTPS origin of Core. */
  readonly origin: string
  /** Asked before every attempt, because a refused WebSocket upgrade gives no reason. */
  readonly session: () => Promise<SessionState>
  readonly open?: (url: string, protocol: string) => Socket
}

/** The connection ended before Core answered. The outcome is unknown until the same operation is sent again. */
export class ConnectionLost extends Error {
  constructor() { super('The connection ended before an answer arrived') }
}

/** Every prepared start is taken. Nothing was created, and the same request can be repeated after a while. */
export class NoStart extends Error {
  readonly retryAfterS: number
  constructor(retryAfterS: number) {
    super('No start is ready')
    this.retryAfterS = retryAfterS
  }
}

/** A lost connection is reported where it is noticed. Anything else would be a fault of this page. */
function ignoreLoss(error: unknown) {
  if (!(error instanceof ConnectionLost)) report('error', 'request failed', {}, error)
}

const connectTimeoutMs = 10_000
/** Core publishes many times a second, so silence means that the connection is gone. */
const silenceMs = 5000
const retryDelaysMs = [500, 1000, 2000, 4000, 8000, 15_000]
const enterAttempts = 5
const enterRetryMs = 500
const exitRetryMs = 2000
/** Quick key changes merge, so a burst never fills Core's command queue. */
const moveSpacingMs = 50
const maxUnanswered = 3
const standing: Point2 = [0, 0]

/** One player's gameplay connection. Core owns every outcome. This only sends intents, keeps the latest
 * snapshot and reconnects. A lost connection never continues in a local world. */
export class OnlineConnection {
  private readonly options: ConnectionOptions
  private readonly listeners = new Set<() => void>()
  private readonly waiting = new Map<number, { resolve(receipt: Receipt): void; reject(error: Error): void }>()
  private socket: Socket | undefined
  /** Distinguishes work of the current attempt from answers to an abandoned one. */
  private attempt = 0
  private failures = 0
  private returning = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private sequence = 0
  /** Core logs the same ID. */
  private connectionId: string | undefined
  private held: Point2 = standing
  private routed = false
  private movedAtMs = -Infinity
  private provisionId: string | undefined
  /** Core only takes new operations that are named in it. */
  private window: string | undefined
  private lastSeen: OnlineView | undefined
  private shipId: string | undefined
  /** The latest movement that Core did not take. No snapshot will ever confirm it. */
  refused: number | undefined
  /** An exit without an answer. It is settled before anything enters the world again. */
  private exiting: { readonly intent: ExitIntent; readonly operationId: string; asked?: true; resolve(receipt: Receipt): void; reject(error: Error): void } | undefined
  binding: PodBinding | undefined
  status: OnlineStatus = { kind: 'connecting', returning: false }
  /** The latest snapshot of the current connection. */
  view: OnlineView | undefined

  constructor(options: ConnectionOptions) { this.options = options }

  /** False from the moment the connection drops until its successor shows the character again. */
  get live() { return this.status.kind === 'live' }
  /** The character's own latest state, kept as last known while not live. */
  get self() { return this.lastSeen?.self }
  get clock() { return this.lastSeen }
  /** The planet on which the character is. */
  get world() { return this.lastSeen?.world }
  /** The Scout that Core assigned to the character. */
  get ownedShipId() { return this.shipId }
  get scout() { return this.lastSeen && aboardScout(this.lastSeen, this.shipId) }
  get ground() { return this.lastSeen && groundOf(this.lastSeen) }
  get partners() { return this.lastSeen ? partnersOf(this.lastSeen) : [] }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Connect now, also from an ended state or while waiting for the next attempt. */
  connect() {
    this.drop()
    this.become({ kind: 'connecting', returning: this.returning })
    void this.openSocket(this.attempt)
  }

  /** Disconnect for good. Core sees this like any lost connection. */
  close() {
    this.drop()
    this.abandonExit()
    this.listeners.clear()
  }

  /** Create the account's new character and enter with it. An unanswered attempt is repeated, never doubled. */
  async begin() {
    if (this.status.kind !== 'no-character') return
    this.provisionId ??= this.newOperationId()
    const { status, result } = await this.transmit({ kind: 'provision' }, this.provisionId)
    if (status !== 'unavailable' && status !== 'limited') this.provisionId = undefined
    if (status === 'unavailable' && result?.kind === 'no-start') throw new NoStart(typeof result.retryAfterS === 'number' ? result.retryAfterS : 30)
    if (status !== 'accepted') throw Error('Core refused to create a character')
    await this.enter(this.attempt)
  }

  /** A new name for one operation. An operation that is repeated keeps its name, also after a reconnect. */
  newOperationId() { return (this.window ? this.window + ':' : '') + crypto.randomUUID() }

  /** Leave the world at once. Core treats this as an unsafe logout wherever the character stands. */
  leave() { return this.request({ kind: 'leave' }, this.newOperationId()) }

  /** Send one operation of the live character and wait for its receipt. Repeat an unanswered one with the same ID.
   * Leaving is the exception. Its promise outlasts a lost connection and settles once the outcome is known. */
  request(intent: Exclude<GameplayIntent, { kind: 'enter' | 'move' | 'walk-to' | 'approach' | 'sync' | QuickIntent['kind'] }>, operationId: string): Promise<Receipt> {
    if (!this.live) return Promise.reject(new ConnectionLost())
    const exit = intent.kind === 'leave' ? { kind: intent.kind } : intent.kind === 'confirm-logout' ? intent as ExitIntent : undefined
    if (!exit) return this.transmit(intent, operationId).then(receipt => this.learn(intent, receipt))
    return new Promise((resolve, reject) => {
      this.abandonExit()
      this.exiting = { intent: exit, operationId, resolve, reject }
      this.settleExit().catch(ignoreLoss)
    })
  }

  /** Ask something about the character's own notebook or chart. */
  ask(intent: QuickIntent): Promise<Receipt> { return this.live ? this.transmit(intent) : Promise.reject(new ConnectionLost()) }

  /** Ask for an exit, or for its outcome after a lost connection. Rejects when that connection ends as well. */
  private async settleExit(): Promise<void> {
    const { exiting } = this
    if (!exiting) return
    const { intent, operationId, asked, resolve } = exiting
    exiting.asked = true
    const { attempt } = this
    const receipt = await this.transmit(intent, operationId)
    if (this.exiting !== exiting) return
    if (receipt.status === 'limited' && asked) {
      // The first attempt may have happened, so its outcome still counts.
      await new Promise(resolve => setTimeout(resolve, exitRetryMs))
      return attempt === this.attempt ? this.settleExit() : undefined
    }
    this.exiting = undefined
    if (receipt.status === 'accepted') {
      const { kind, outcome } = (receipt.result ?? {}) as { kind?: unknown; outcome?: unknown }
      if (kind === 'terminal') this.died(outcome)
      else this.end(intent.kind === 'leave' ? 'left' : 'asleep')
    }
    resolve(receipt)
  }

  private abandonExit() {
    this.exiting?.reject(new ConnectionLost())
    this.exiting = undefined
  }

  /** Remember what only an answer tells about the character's pod. */
  private learn(intent: GameplayIntent, receipt: Receipt) {
    const { binding } = this, { status, result = {} } = receipt
    if (status !== 'accepted' || !binding) return receipt
    const { code, ...rest } = binding
    if (intent.kind === 'issue-transfer-code') this.binding = typeof result.code === 'string'
      ? { ...rest, code: { text: result.code, expiresAt: String(result.expiresAt) } } : rest
    else if (intent.kind === 'revoke-transfer-code') this.binding = rest
    else if (intent.kind === 'review-transfer' && result.kind === 'approved') this.binding = { ...binding, approvedId: intent.proposalId }
    else if (intent.kind === 'commit-transfer') this.binding = { podId: String(result.podId) }
    return receipt
  }

  /** Hold a walking direction. Returns the sequence that carries it, or nothing while it is unchanged or has to wait. */
  steer(direction: Point2, nowMs: number): number | undefined {
    const [x, y] = direction
    const unchanged = x === this.held[0] && y === this.held[1]
    if (!this.live || unchanged && !(this.routed && (x || y)) || nowMs - this.movedAtMs < moveSpacingMs || this.waiting.size >= maxUnanswered) return
    this.movedAtMs = nowMs
    this.held = direction
    this.routed = false
    this.forget({ kind: 'move', x, y })
    return this.sequence
  }

  /** Let Core walk the character to a spot in a visible frame. */
  walkTo(frameId: string, [x, y]: Point2) { return this.route({ kind: 'walk-to', frameId, x, y }) }

  /** Let Core walk the character to where it can use something. */
  approach(targetId: string) { return this.route({ kind: 'approach', targetId }) }

  private route(intent: GameplayIntent): number | undefined {
    if (!this.live || this.waiting.size >= maxUnanswered) return
    this.held = standing
    this.routed = true
    this.forget(intent)
    return this.sequence
  }

  /** Stop walking, including a route. */
  halt(): number | undefined {
    if (!this.live || !this.routed && !this.held.some(Boolean)) return
    this.release()
    this.forget({ kind: 'move', x: 0, y: 0 })
    return this.sequence
  }

  /** Core dropped the held direction by itself. */
  release() {
    this.held = standing
    this.routed = false
  }

  private become(status: OnlineStatus) {
    this.status = status
    this.changed()
  }

  private changed() { for (const listener of [...this.listeners]) listener() }

  private async openSocket(attempt: number) {
    const session = await this.options.session().catch((error: unknown) => {
      report('warn', 'session check failed', {}, error)
      return 'unavailable' as const
    })
    if (attempt !== this.attempt) return
    if (session === 'anonymous' || session === 'ineligible') { this.end(session); return }
    if (session === 'unavailable') { this.lost('session unavailable'); return }
    const url = this.options.origin.replace(/^http/, 'ws') + gameplayPath
    const { open = (url: string, protocol: string) => new WebSocket(url, protocol) } = this.options
    const socket = this.socket = open(url, gameplaySubprotocol)
    this.expect(connectTimeoutMs, 'no answer to the connection')
    socket.onmessage = ({ data }) => {
      this.expect(silenceMs, 'silence')
      let message: GameplayMessage
      let view: OnlineView | undefined
      try {
        message = decodeGameplayMessage(String(data))
        if (message.kind === 'world') describeWorld(message.definition)
        if (message.kind === 'snapshot') view = readSnapshot(message, this.view)
      } catch (error) {
        report('error', 'message not understood', { connectionId: this.connectionId, protocol: gameplaySubprotocol }, error)
        this.end('incompatible')
        return
      }
      if (message.kind === 'connected') {
        this.connectionId = message.connectionId
        report('info', 'connected', { connectionId: message.connectionId })
        this.resume(attempt).catch(ignoreLoss)
      }
      else if (message.kind === 'window') this.window = message.window
      else if (message.kind === 'receipt') this.answered(message)
      else if (view) this.observed(view)
      else if (message.kind === 'unavailable') report('warn', 'Core is unavailable', { connectionId: this.connectionId })
      // `unavailable` is followed by a close, which starts the next attempt.
    }
    socket.onclose = ({ code, reason }) => {
      if (code === 1008 && reason === 'Session replaced') this.end('replaced')
      else if (code === 1008 && reason === unsupportedVersion) this.end('incompatible')
      else this.lost('closed', { code, reason })
    }
  }

  /** Entering again would undo an exit whose answer was lost, so that comes first. */
  private async resume(attempt: number) {
    if (this.exiting) {
      await this.settleExit()
      if (attempt !== this.attempt || this.status.kind !== 'connecting') return
    }
    await this.enter(attempt)
  }

  /** Enter on this connection. A character whose previous connection is still ending is refused for a moment. */
  private async enter(attempt: number) {
    for (let tries = 0; tries < enterAttempts; tries++) {
      const { status, result } = await this.transmit({ kind: 'enter' })
      if (status === 'accepted') {
        const { kind, outcome, shipId, podId } = result!
        this.shipId = typeof shipId === 'string' ? shipId : undefined
        // A character that never left the world keeps what this page learned.
        const known = kind === 'reconnected' && this.binding?.podId === podId ? this.binding : undefined
        this.binding = known ?? { podId: typeof podId === 'string' ? podId : null }
        if (kind === 'no-run' || kind === 'terminal') this.died(outcome)
        return
      }
      await new Promise(resolve => setTimeout(resolve, enterRetryMs))
      if (attempt !== this.attempt) return
    }
    this.lost('entry refused')
  }

  /** The account has no living character. `outcome` tells how the last one died. */
  private died(outcome: unknown) {
    const { cause } = (outcome ?? {}) as { cause?: unknown }
    this.returning = false
    this.release()
    this.become({ kind: 'no-character', ...(typeof cause === 'string' && { cause }) })
  }

  private observed(view: OnlineView) {
    // A late snapshot never replaces a newer one.
    if (this.view && view.tick < this.view.tick) return
    this.view = view
    if (view.self) {
      this.lastSeen = view
      const { binding } = this, { podId = null } = view.self
      // Another traveler can take the pod at any time. What was accepted belonged to the old one.
      if (binding && binding.podId !== podId) this.binding = { podId, ...(binding.code && { code: binding.code }) }
      this.failures = 0
      this.returning = true
      if (this.live) this.changed()
      else this.become({ kind: 'live' })
    } else if (this.live && !this.exiting) {
      // The character left the world without this player asking. Entering again tells why.
      this.release()
      this.become({ kind: 'connecting', returning: true })
      this.enter(this.attempt).catch(ignoreLoss)
    }
  }

  private answered(receipt: Receipt) {
    const sequence = Number(receipt.sequence)
    const request = this.waiting.get(sequence)
    this.waiting.delete(sequence)
    request?.resolve(receipt)
  }

  private transmit(intent: GameplayIntent, operationId?: string): Promise<Receipt> {
    const { socket } = this
    if (!socket) return Promise.reject(new ConnectionLost())
    const sequence = ++this.sequence
    return new Promise((resolve, reject) => {
      this.waiting.set(sequence, { resolve, reject })
      socket.send(encodeGameplayCommand({ version: gameplayVersion, kind: 'command', sequence: String(sequence), intent,
        ...(operationId !== undefined && { operationId }) }))
    })
  }

  /** Movement is confirmed by snapshots, so its receipt only frees the queue or says that no snapshot will follow. */
  private forget(intent: GameplayIntent) {
    const { attempt } = this
    this.transmit(intent).then(({ status, sequence }) => {
      if (status === 'accepted' || attempt !== this.attempt) return
      this.refused = Number(sequence)
      this.changed()
    }).catch(ignoreLoss)
  }

  private expect(withinMs: number, otherwise: string) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.lost(otherwise, { withinMs }), withinMs)
  }

  private lost(cause: string, details = {}) {
    const { connectionId } = this
    this.drop()
    const delayMs = retryDelaysMs[Math.min(this.failures++, retryDelaysMs.length - 1)]!
    report('warn', 'connection lost', { cause, ...details, connectionId, failures: this.failures, retryMs: delayMs })
    this.timer = setTimeout(() => this.connect(), delayMs)
    this.become({ kind: 'offline', returning: this.returning, retryAtMs: Date.now() + delayMs })
  }

  private end(reason: Extract<OnlineStatus, { kind: 'ended' }>['reason']) {
    report(reason === 'incompatible' ? 'error' : 'info', 'connection ended', { reason, connectionId: this.connectionId })
    this.drop()
    this.abandonExit()
    this.become({ kind: 'ended', reason })
  }

  /** Abandon the current attempt with everything that belonged to it. */
  private drop() {
    this.attempt++
    clearTimeout(this.timer)
    const { socket } = this
    this.socket = undefined
    if (socket) {
      socket.onmessage = socket.onclose = null
      socket.close()
    }
    this.connectionId = undefined
    this.view = undefined
    this.sequence = 0
    this.refused = undefined
    this.release()
    this.movedAtMs = -Infinity
    const unanswered = [...this.waiting.values()]
    this.waiting.clear()
    for (const { reject } of unanswered) reject(new ConnectionLost())
  }
}
