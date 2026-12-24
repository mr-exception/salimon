import {
  decodeGameplayMessage, encodeGameplayCommand, gameplayPath, gameplaySubprotocol, gameplayVersion,
  type GameplayIntent, type GameplayMessage, type GameplayResult,
} from '../../../core/src/gameplay-network/protocol.ts'
import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import { aboardScout, readSnapshot, type OnlineView } from './world.ts'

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
  | { readonly kind: 'ended'; readonly reason: 'anonymous' | 'ineligible' | 'replaced' | 'incompatible' | 'left' }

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

const connectTimeoutMs = 10_000
/** Core publishes many times a second, so silence means that the connection is gone. */
const silenceMs = 5000
const retryDelaysMs = [500, 1000, 2000, 4000, 8000, 15_000]
const enterAttempts = 5
const enterRetryMs = 500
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
  private held: Point2 = standing
  private routed = false
  private movedAtMs = -Infinity
  private provisionId: string | undefined
  private lastSeen: OnlineView | undefined
  private shipId: string | undefined
  status: OnlineStatus = { kind: 'connecting', returning: false }
  /** The latest snapshot of the current connection. */
  view: OnlineView | undefined

  constructor(options: ConnectionOptions) { this.options = options }

  /** False from the moment the connection drops until its successor shows the character again. */
  get live() { return this.status.kind === 'live' }
  /** The character's own latest state, kept as last known while not live. */
  get self() { return this.lastSeen?.self }
  get scout() { return this.lastSeen && aboardScout(this.lastSeen, this.shipId) }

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
    this.listeners.clear()
  }

  /** Create the account's new character and enter with it. An unanswered attempt is repeated, never doubled. */
  async begin() {
    if (this.status.kind !== 'no-character') return
    this.provisionId ??= crypto.randomUUID()
    const { status } = await this.transmit({ kind: 'provision' }, this.provisionId)
    if (status !== 'unavailable') this.provisionId = undefined
    if (status !== 'accepted') throw Error('Core refused to create a character')
    await this.enter(this.attempt)
  }

  /** Leave the world at once. Core treats this as an unsafe logout wherever the character stands. */
  async leave(operationId: string) {
    const receipt = await this.request({ kind: 'leave' }, operationId)
    if (receipt.status === 'accepted') this.end('left')
    return receipt
  }

  /** Send one operation of the live character and wait for its receipt. Repeat an unanswered one with the same ID. */
  request(intent: Exclude<GameplayIntent, { kind: 'enter' | 'move' | 'walk-to' | 'sync' }>, operationId: string): Promise<Receipt> {
    return this.live ? this.transmit(intent, operationId) : Promise.reject(new ConnectionLost())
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
  walkTo(frameId: string, [x, y]: Point2): number | undefined {
    if (!this.live || this.waiting.size >= maxUnanswered) return
    this.held = standing
    this.routed = true
    this.forget({ kind: 'walk-to', frameId, x, y })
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
    const session = await this.options.session().catch(() => 'unavailable' as const)
    if (attempt !== this.attempt) return
    if (session === 'anonymous' || session === 'ineligible') { this.end(session); return }
    if (session === 'unavailable') { this.lost(); return }
    const url = this.options.origin.replace(/^http/, 'ws') + gameplayPath
    const { open = (url: string, protocol: string) => new WebSocket(url, protocol) } = this.options
    const socket = this.socket = open(url, gameplaySubprotocol)
    this.expect(connectTimeoutMs)
    socket.onmessage = ({ data }) => {
      this.expect(silenceMs)
      let message: GameplayMessage
      let view: OnlineView | undefined
      try {
        message = decodeGameplayMessage(String(data))
        if (message.kind === 'snapshot') view = readSnapshot(message)
      } catch { this.end('incompatible'); return }
      if (message.kind === 'connected') this.enter(attempt).catch(() => {})
      else if (message.kind === 'receipt') this.answered(message)
      else if (view) this.observed(view)
      // `unavailable` is followed by a close, which starts the next attempt.
    }
    socket.onclose = ({ code, reason }) => {
      if (code === 1008 && reason === 'Session replaced') this.end('replaced')
      else this.lost()
    }
  }

  /** Enter on this connection. A character whose previous connection is still ending is refused for a moment. */
  private async enter(attempt: number) {
    for (let tries = 0; tries < enterAttempts; tries++) {
      const { status, result } = await this.transmit({ kind: 'enter' })
      if (status === 'accepted') {
        const { kind, outcome, shipId } = result as GameplayResult & { outcome?: { cause?: unknown } }
        this.shipId = typeof shipId === 'string' ? shipId : undefined
        if (kind !== 'no-run' && kind !== 'terminal') return
        this.returning = false
        this.become({ kind: 'no-character', ...(typeof outcome?.cause === 'string' && { cause: outcome.cause }) })
        return
      }
      await new Promise(resolve => setTimeout(resolve, enterRetryMs))
      if (attempt !== this.attempt) return
    }
    this.lost()
  }

  private observed(view: OnlineView) {
    // A late snapshot never replaces a newer one.
    if (this.view && view.tick < this.view.tick) return
    this.view = view
    if (view.self) {
      this.lastSeen = view
      this.failures = 0
      this.returning = true
      if (this.live) this.changed()
      else this.become({ kind: 'live' })
    } else if (this.live) {
      // The character left the world without this player asking. Entering again tells why.
      this.release()
      this.become({ kind: 'connecting', returning: true })
      this.enter(this.attempt).catch(() => {})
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

  /** Movement is confirmed by snapshots, so its receipt only frees the queue. */
  private forget(intent: GameplayIntent) { this.transmit(intent).catch(() => {}) }

  private expect(withinMs: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.lost(), withinMs)
  }

  private lost() {
    this.drop()
    const delayMs = retryDelaysMs[Math.min(this.failures++, retryDelaysMs.length - 1)]!
    this.timer = setTimeout(() => this.connect(), delayMs)
    this.become({ kind: 'offline', returning: this.returning, retryAtMs: Date.now() + delayMs })
  }

  private end(reason: Extract<OnlineStatus, { kind: 'ended' }>['reason']) {
    this.drop()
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
    this.view = undefined
    this.sequence = 0
    this.release()
    this.movedAtMs = -Infinity
    const unanswered = [...this.waiting.values()]
    this.waiting.clear()
    for (const { reject } of unanswered) reject(new ConnectionLost())
  }
}
