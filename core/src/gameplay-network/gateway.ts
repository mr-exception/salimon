import { randomUUID } from 'node:crypto'
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { log, occasionalLog } from '../log'
import { accessCookie, cookie } from '../sessions/controller'
import {
  decodeGameplayCommand, encodeGameplayMessage, gameplayPath, gameplaySubprotocol, gameplayVersion, unsupportedVersion,
  type GameplayCommand, type GameplayMessage, type GameplayReceipt, type GameplayResult, type VisibleSnapshot,
} from './protocol'

interface Session {
  readonly accountId: string
  readonly sessionId: string
  readonly gameplayAccess: boolean
}

/** Abort reason of a connection's signal. An outage is caused by Core, never by the player's network or session. */
export type ConnectionEnd = 'lost' | 'outage'

export interface GameplayConnection {
  readonly accountId: string
  readonly sessionId: string
  readonly connectionId: string
  readonly signal: AbortSignal
  /** Admission owners must check this again immediately before accepting queued work. */
  current(): boolean
}

export interface GameplayAuthority {
  ready(): boolean
  admit(connection: GameplayConnection, command: GameplayCommand): Promise<GameplayReceipt |
    { readonly status: GameplayReceipt; readonly result?: GameplayResult }>
  /** The live owner resolves interest and scanner grants using this authenticated connection. */
  observe(connection: GameplayConnection): Promise<{
    readonly snapshot: VisibleSnapshot
    readonly interest: ReadonlySet<string>
    readonly scanner: ReadonlySet<string>
  }>
  onPublished?(listener: () => void): () => void
}

export interface GameplayTransport {
  readonly authority: GameplayAuthority
  readonly limits: {
    readonly connections: number
    readonly handshakeMs: number
    readonly revalidateMs: number
    readonly ownerRequestMs: number
    readonly inboundBytes: number
    readonly queuedCommands: number
    readonly commandsPerSecond: number
    readonly outboundBytes: number
  }
}

type Options = GameplayTransport & {
  readonly origins: readonly string[]
  authenticate(token: string): Promise<Session | null>
  secure?(request: IncomingMessage): boolean
}

type Details = Readonly<Record<string, unknown>>
/** Ends that are nobody's fault. */
const expectedEnds = new Set(['Connection closed', 'Session replaced', 'Session unavailable', 'Core shutting down'])

interface Peer {
  stop(code: number, reason: string, end?: ConnectionEnd): void
  refresh(): Promise<void>
  refreshSession(): Promise<void>
}

/** Any version of the browser protocol. Only the current one is served. */
const versionedSubprotocol = /^salimon\.gameplay\.v\d{1,6}$/
const maxTimer = 2_147_483_647
const validLimits = (limits: GameplayTransport['limits']) =>
  [limits.connections, limits.handshakeMs, limits.revalidateMs, limits.ownerRequestMs, limits.inboundBytes,
    limits.queuedCommands, limits.commandsPerSecond, limits.outboundBytes].every(
    value => Number.isSafeInteger(value) && value > 0 && value <= maxTimer)

function rejectUpgrade(socket: Duplex, status: 400 | 401 | 403 | 404 | 503) {
  if (socket.destroyed) return
  socket.once('error', () => socket.destroy())
  socket.end('HTTP/1.1 ' + status + ' Request rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
}

function messageText(data: RawData) {
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  return (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)).toString('utf8')
}

/** B1 authenticates the opaque session. The region owner resolves all gameplay authority. */
export function attachGameplayGateway(server: Server, options: Options) {
  const limits = { ...options.limits }
  if (!validLimits(limits) || !options.origins.length || options.origins.some(origin => new URL(origin).origin !== origin)) {
    throw Error('Invalid gameplay WebSocket configuration')
  }
  const origins = new Set(options.origins)
  const sockets = new WebSocketServer({ noServer: true, maxPayload: limits.inboundBytes, perMessageDeflate: false })
  const peers = new Map<string, Peer>()
  const handshakes = new Set<Duplex>()
  const logRefusal = occasionalLog()
  let closing = false

  const authorityReady = () => {
    try { return options.authority.ready() } catch (error) {
      logRefusal('authority', 'error', 'core.gameplay_owner_failed', {}, error)
      return false
    }
  }

  function connect(socket: WebSocket, session: Session, token: string) {
    const abort = new AbortController()
    const { accountId, sessionId } = session
    const connectionId = randomUUID()
    const connectedAt = performance.now()
    const current = () => !abort.signal.aborted && peers.get(accountId) === peer && socket.readyState === WebSocket.OPEN
    const connection = { accountId, sessionId, connectionId, signal: abort.signal, current }
    let previousSequence = 0n
    let arrivals: number[] = []
    let queued = 0
    let commands = Promise.resolve()
    let check: Promise<boolean> | undefined
    let snapshot: Promise<void> | undefined
    let lastSnapshotTick: bigint | undefined
    let catalogRevision: string | undefined

    /** Only the first reason ends a connection, and so it is the one in the log. */
    function detach(end: ConnectionEnd, reason: string, details: Details = {}, error?: unknown) {
      if (!abort.signal.aborted) {
        const expected = expectedEnds.has(reason)
        log(expected ? 'info' : end === 'outage' ? 'error' : 'warn', 'core.player_disconnected', { connectionId, reason,
          ...details, connectedMs: Math.round(performance.now() - connectedAt), sequence: String(previousSequence) }, error)
      }
      if (peers.get(accountId) === peer) peers.delete(accountId)
      abort.abort(end)
    }

    function stop(code: number, reason: string, end: ConnectionEnd = 'lost', details?: Details, error?: unknown) {
      detach(end, reason, details, error)
      socket.close(code, reason)
    }

    socket.on('close', code => detach('lost', 'Connection closed', { code }))
    socket.on('error', error => { detach('lost', 'Connection failed', {}, error); socket.terminate() })

    function send(message: GameplayMessage) {
      if (!current()) return false
      const encoded = encodeGameplayMessage(message)
      if (socket.bufferedAmount + Buffer.byteLength(encoded) > limits.outboundBytes) {
        detach('lost', 'Player reads too slowly', { bufferedBytes: socket.bufferedAmount, allowedBytes: limits.outboundBytes })
        socket.terminate()
        return false
      }
      socket.send(encoded)
      return true
    }

    function unavailable(details: Details, error?: unknown) {
      send({ version: gameplayVersion, kind: 'unavailable' })
      stop(1013, 'Gameplay unavailable', 'outage', details, error)
    }

    async function bounded<T>(run: () => Promise<T>) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([Promise.resolve().then(run), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('Gameplay owner request timed out')), limits.ownerRequestMs)
        })])
      } finally { clearTimeout(timer) }
    }

    function authorize() {
      if (!current()) return Promise.resolve(false)
      if (!authorityReady()) {
        unavailable({ during: 'authorize', cause: 'owner_not_ready' })
        return Promise.resolve(false)
      }
      return check ??= bounded(() => options.authenticate(token)).then(result => {
        if (!current()) return false
        if (!result?.gameplayAccess || result.accountId !== accountId || result.sessionId !== sessionId) {
          stop(1008, 'Session unavailable')
          return false
        }
        if (!authorityReady()) {
          unavailable({ during: 'authorize', cause: 'owner_not_ready' })
          return false
        }
        return true
      }).catch(error => { if (current()) unavailable({ during: 'authorize' }, error); return false }).finally(() => { check = undefined })
    }

    function refresh() {
      if (!current()) return Promise.resolve()
      return snapshot ??= (async () => {
        if (!await authorize()) return
        const { snapshot: visible, interest, scanner } = await bounded(() => options.authority.observe(connection))
        if (!await authorize()) return
        const tick = BigInt(visible.tick)
        if ((lastSnapshotTick !== undefined && tick < lastSnapshotTick) ||
            (catalogRevision !== undefined && visible.catalogRevision !== catalogRevision)) {
          unavailable({ during: 'observe', cause: 'snapshot_out_of_order', tick: visible.tick, lastTick: String(lastSnapshotTick) })
          return
        }
        const entities = visible.entities.filter(entity =>
          (entity.kind === 'scanner-contact' ? scanner : interest).has(entity.id))
        if (send({ version: gameplayVersion, kind: 'snapshot', tick: visible.tick, epochS: visible.epochS,
          catalogRevision: visible.catalogRevision, entities, ...(visible.self && { self: visible.self }) })) {
          lastSnapshotTick = tick
          catalogRevision = visible.catalogRevision
        }
      })().catch(error => { if (current()) unavailable({ during: 'observe' }, error) }).finally(() => { snapshot = undefined })
    }

    const peer = { refresh, stop, refreshSession: async () => { await authorize() } }
    const replaced = peers.get(accountId)
    peers.set(accountId, peer)
    replaced?.stop(1008, 'Session replaced')
    log('info', 'core.player_connected', { connectionId, connections: peers.size })
    send({ version: gameplayVersion, kind: 'connected', connectionId })
    void refresh()

    socket.on('message', (data, binary) => {
      if (!current()) return
      const now = performance.now()
      arrivals = arrivals.filter(time => now - time < 1000)
      if (binary || queued >= limits.queuedCommands || arrivals.length >= limits.commandsPerSecond) {
        stop(1008, 'Gameplay input limit', 'lost', { cause: binary ? 'binary' : queued >= limits.queuedCommands ? 'queue' : 'rate' })
        return
      }
      let command: GameplayCommand
      try {
        command = decodeGameplayCommand(messageText(data))
        const next = BigInt(command.sequence)
        if (next !== previousSequence + 1n) throw Error('Nonconsecutive input')
        previousSequence = next
      } catch (error) {
        stop(1008, 'Invalid gameplay input', 'lost', {}, error)
        return
      }
      arrivals.push(now)
      queued++
      commands = commands.then(async () => {
        if (!await authorize()) return
        const outcome = command.intent.kind === 'sync' ? 'accepted' : await bounded(() => options.authority.admit(connection, command))
        const { status, result }: { status: GameplayReceipt; result?: GameplayResult } =
          typeof outcome === 'string' ? { status: outcome } : outcome
        if (!await authorize()) return
        if (send({ version: gameplayVersion, kind: 'receipt', sequence: command.sequence, status,
          ...(command.operationId === undefined ? {} : { operationId: command.operationId }), ...(result && { result }) }) && status === 'accepted') {
          await refresh()
        }
      }).catch(error => { if (current()) unavailable({ during: 'command', intent: command.intent.kind }, error) }).finally(() => { queued-- })
    })
  }

  async function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    if (request.url !== gameplayPath) {
      if (server.listenerCount('upgrade') === 1) rejectUpgrade(socket, 404)
      return
    }
    if (options.secure?.(request) === false || typeof request.headers.origin !== 'string' || !origins.has(request.headers.origin)) {
      const cause = options.secure?.(request) === false ? 'not_https_or_untrusted_proxy' : 'origin'
      logRefusal(cause, 'warn', 'core.gameplay_refused', { status: 403, cause })
      rejectUpgrade(socket, 403)
      return
    }
    const requested = request.headers['sec-websocket-protocol']
    if (request.method !== 'GET' || !requested || !versionedSubprotocol.test(requested)) {
      rejectUpgrade(socket, 400)
      return
    }
    if (closing || !authorityReady() || sockets.clients.size + handshakes.size >= limits.connections) {
      const cause = closing ? 'closing' : sockets.clients.size + handshakes.size >= limits.connections ? 'full' : 'owner_not_ready'
      logRefusal(cause, 'warn', 'core.gameplay_refused', { status: 503, cause, connections: sockets.clients.size })
      rejectUpgrade(socket, 503)
      return
    }
    const token = cookie({ headers: request.headers, ip: '' }, accessCookie)
    if (!token) { rejectUpgrade(socket, 401); return }

    const onSocketError = () => socket.destroy()
    socket.on('error', onSocketError)
    socket.pause()
    handshakes.add(socket)
    const timeout = setTimeout(() => socket.destroy(), limits.handshakeMs)
    try {
      const session = await options.authenticate(token)
      if (socket.destroyed || closing) return
      if (!session?.gameplayAccess) { rejectUpgrade(socket, 401); return }
      if (!authorityReady()) { rejectUpgrade(socket, 503); return }
      sockets.handleUpgrade(request, socket, head, client => {
        // A browser cannot read why an upgrade was refused, so an outdated page is told by a close reason.
        // It never becomes the account's connection, so it cannot replace a current page.
        if (requested === gameplaySubprotocol) connect(client, session, token)
        else {
          logRefusal('version', 'warn', 'core.gameplay_refused', { cause: 'version', requested, served: gameplaySubprotocol })
          client.on('error', () => client.terminate())
          client.close(1008, unsupportedVersion)
        }
        socket.resume()
      })
    } catch (error) {
      logRefusal('handshake', 'error', 'core.gameplay_refused', { status: 503, cause: 'handshake' }, error)
      rejectUpgrade(socket, 503)
    } finally {
      clearTimeout(timeout)
      handshakes.delete(socket)
      socket.off('error', onSocketError)
    }
  }

  const publish = () => { for (const peer of peers.values()) void peer.refresh() }
  const unsubscribe = options.authority.onPublished?.(publish)
  const revalidation = setInterval(() => { for (const peer of peers.values()) void peer.refreshSession() }, limits.revalidateMs)
  revalidation.unref()
  server.on('upgrade', upgrade)
  return {
    publish,
    close() {
      if (closing) return
      closing = true
      unsubscribe?.()
      clearInterval(revalidation)
      server.off('upgrade', upgrade)
      for (const socket of handshakes) socket.destroy()
      for (const peer of peers.values()) peer.stop(1001, 'Core shutting down', 'outage')
      for (const socket of sockets.clients) socket.terminate()
      sockets.close()
    },
  }
}
