import { randomUUID } from 'node:crypto'
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { clientKeys, windowedCounter, workSlots } from '../admission'
import { log, occasionalLog } from '../log'
import { accessCookie, cookie } from '../sessions/controller'
import {
  type WorldDefinition, decodeGameplayCommand, encodeGameplayMessage, gameplayPath, gameplaySubprotocol, gameplayVersion, unsupportedVersion,
  type GameplayCommand, type GameplayMessage, type GameplayReceipt, type GameplayResult, type VisibleSnapshot,
} from './protocol'

/** The access of one signed-in player for as long as the connection lasts. */
interface Grant {
  readonly accountId: string
  readonly sessionId: string
  access(): 'allowed' | 'denied' | 'uncertain'
  settled(): Promise<void>
  onDenied(listener: () => void): void
  release(): void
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
    /** The region that the snapshot shows. Ticks and the catalog revision only go on within one. */
    readonly regionId?: string
  }>
  /** `sees` tells which connections the publication concerns. Without it all of them. */
  onPublished?(listener: (sees?: (connectionId: string) => boolean) => void): () => void
  /** What a client has to know about a planet that it does not contain, or nothing if it has it. */
  definition?(catalogRevision: string): WorldDefinition | undefined
  /** Names the operations of one account for a while. The gateway hands out a new window after `renewMs`. */
  readonly windows?: { issue(accountId: string): string; readonly renewMs: number }
}

/** Protects the way in and the durable work behind it. A deployment that names none of these gets these values. */
export const admissionDefaults = {
  /** Authentications in progress for new connections. They never take the place of a player. */
  pendingHandshakes: 8,
  handshakesPerClient: 2,
  attemptsPerClientPerMinute: 20,
  heartbeatMs: 30_000,
  heartbeatTimeoutMs: 10_000,
  /** New operations of one account, whichever connection it uses. Asking again for an outcome has a budget of the same size. */
  operationsPerMinute: 60,
  operationBurst: 12,
  /** Flight forecasts cost much computing and change nothing. */
  forecastsPerMinute: 6,
} as const

export interface GameplayTransport {
  readonly authority: GameplayAuthority
  readonly limits: Partial<Readonly<Record<keyof typeof admissionDefaults, number>>> & {
    /** Accounts with a live connection. An account has one. */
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
  /** Check a token once and return the access that it gives from now on. */
  authenticate(token: string): Promise<Grant | null>
  secure?(request: IncomingMessage): boolean
  /** The address of the client as the trusted ingress reports it. */
  clientAddress?(request: IncomingMessage): string
}

type Details = Readonly<Record<string, unknown>>
/** Ends that are nobody's fault. */
const expectedEnds = new Set(['Connection closed', 'Session replaced', 'Session unavailable', 'Core shutting down'])

interface Peer {
  stop(code: number, reason: string, end?: ConnectionEnd): void
  refresh(): Promise<void>
  refreshSession(): Promise<void>
  probe(): void
  readonly connectionId: string
  /** The order in which connections asked to come in. */
  readonly attempt: number
}

/** What one account may send, whichever connection it uses. */
interface Budget { arrivals: number[]; queued: number }

/** Any version of the browser protocol. Only the current one is served. */
const versionedSubprotocol = /^salimon\.gameplay\.v\d{1,6}$/
const maxTimer = 2_147_483_647
/** Complete the limits of a deployment, or return null when they cannot work. */
export function gatewayLimits(supplied: GameplayTransport['limits']) {
  const limits = { ...admissionDefaults, ...supplied }
  const valid = [limits.connections, limits.handshakeMs, limits.revalidateMs, limits.ownerRequestMs, limits.inboundBytes,
    limits.queuedCommands, limits.commandsPerSecond, limits.outboundBytes, limits.pendingHandshakes, limits.handshakesPerClient,
    limits.attemptsPerClientPerMinute, limits.heartbeatMs, limits.heartbeatTimeoutMs,
    limits.operationsPerMinute, limits.operationBurst, limits.forecastsPerMinute].every(
    value => Number.isSafeInteger(value) && value > 0 && value <= maxTimer) &&
    limits.handshakesPerClient <= limits.pendingHandshakes && limits.heartbeatTimeoutMs < limits.heartbeatMs
  return valid ? limits : null
}

function rejectUpgrade(socket: Duplex, status: 400 | 401 | 403 | 404 | 429 | 503, retryAfterMs?: number) {
  if (socket.destroyed) return
  socket.once('error', () => socket.destroy())
  socket.end('HTTP/1.1 ' + status + ' Request rejected\r\nConnection: close\r\nContent-Length: 0\r\n' +
    (retryAfterMs === undefined ? '' : 'Retry-After: ' + Math.ceil(retryAfterMs / 1000) + '\r\n') + '\r\n')
}

function messageText(data: RawData) {
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  return (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)).toString('utf8')
}

/** B1 authenticates the opaque session. The region owner resolves all gameplay authority. */
export function attachGameplayGateway(server: Server, options: Options) {
  const limits = gatewayLimits(options.limits)
  if (!limits || !options.origins.length || options.origins.some(origin => new URL(origin).origin !== origin)) {
    throw Error('Invalid gameplay WebSocket configuration')
  }
  return openGateway(server, options, limits)
}

function openGateway(server: Server, options: Options, limits: NonNullable<ReturnType<typeof gatewayLimits>>) {
  const origins = new Set(options.origins)
  const sockets = new WebSocketServer({ noServer: true, maxPayload: limits.inboundBytes, perMessageDeflate: false })
  const peers = new Map<string, Peer>()
  const handshakes = new Set<Duplex>()
  const budgets = new Map<string, Budget>()
  const clientKey = clientKeys()
  const attempts = windowedCounter(limits.attemptsPerClientPerMinute, 60_000)
  const pending = workSlots(limits.pendingHandshakes, limits.handshakesPerClient)
  let lastAttempt = 0
  const logRefusal = occasionalLog()
  let closing = false

  const authorityReady = () => {
    try { return options.authority.ready() } catch (error) {
      logRefusal('authority', 'error', 'core.gameplay_owner_failed', {}, error)
      return false
    }
  }

  /** The budget outlives a connection for as long as it limits anything. */
  function budgetOf(accountId: string) {
    const now = performance.now()
    for (const [id, { arrivals, queued }] of budgets) {
      if (!peers.has(id) && !queued && !arrivals.some(time => now - time < 1000)) budgets.delete(id)
    }
    let budget = budgets.get(accountId)
    if (!budget) budgets.set(accountId, budget = { arrivals: [], queued: 0 })
    return budget
  }

  /** Say goodbye, but do not wait long for a client that does not answer. */
  function closeSocket(socket: WebSocket, code: number, reason: string) {
    socket.close(code, reason)
    const timer = setTimeout(() => socket.terminate(), limits.heartbeatTimeoutMs)
    timer.unref()
    socket.once('close', () => clearTimeout(timer))
  }

  function connect(socket: WebSocket, grant: Grant, attempt: number) {
    const abort = new AbortController()
    const { accountId, sessionId } = grant
    const connectionId = randomUUID()
    const connectedAt = performance.now()
    const current = () => !abort.signal.aborted && peers.get(accountId) === peer && socket.readyState === WebSocket.OPEN
    const connection = { accountId, sessionId, connectionId, signal: abort.signal, current }
    let previousSequence = 0n
    const budget = budgetOf(accountId)
    let silence: ReturnType<typeof setTimeout> | undefined
    let commands = Promise.resolve()
    let check: Promise<void> | undefined
    let snapshot: Promise<void> | undefined
    let lastSnapshotTick: bigint | undefined
    let catalogRevision: string | undefined
    let describedRevision: string | undefined
    let shownRegion: string | undefined
    let windowAt = -Infinity

    function renewWindow() {
      const { windows } = options.authority, now = performance.now()
      if (!windows || now - windowAt < windows.renewMs) return
      windowAt = now
      send({ version: gameplayVersion, kind: 'window', window: windows.issue(accountId) })
    }

    /** Only the first reason ends a connection, and so it is the one in the log. */
    function detach(end: ConnectionEnd, reason: string, details: Details = {}, error?: unknown) {
      if (!abort.signal.aborted) {
        const expected = expectedEnds.has(reason)
        log(expected ? 'info' : end === 'outage' ? 'error' : 'warn', 'core.player_disconnected', { connectionId, reason,
          ...details, connectedMs: Math.round(performance.now() - connectedAt), sequence: String(previousSequence) }, error)
      }
      if (peers.get(accountId) === peer) peers.delete(accountId)
      clearTimeout(silence)
      grant.release()
      abort.abort(end)
    }

    function stop(code: number, reason: string, end: ConnectionEnd = 'lost', details?: Details, error?: unknown) {
      detach(end, reason, details, error)
      closeSocket(socket, code, reason)
    }

    /** Ask whether the client is still there. Browsers answer by themselves. */
    function probe() {
      if (!current() || silence) return
      socket.ping()
      silence = setTimeout(() => {
        // After a stall of Core this timer runs before the answers that already arrived are read, so read them first.
        setImmediate(() => {
          if (!silence || !current()) return
          detach('lost', 'Player stopped answering', { allowedMs: limits.heartbeatTimeoutMs })
          socket.terminate()
        })
      }, limits.heartbeatTimeoutMs)
      silence.unref()
    }
    socket.on('pong', () => { clearTimeout(silence); silence = undefined })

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

    /** Whether this player may be served right now. It normally asks no database. While the access is uncertain, nothing goes
     * out or in, and the connection ends when that takes too long. */
    async function authorize() {
      for (;;) {
        if (!current()) return false
        if (!authorityReady()) {
          unavailable({ during: 'authorize', cause: 'owner_not_ready' })
          return false
        }
        const access = grant.access()
        if (access === 'allowed') return true
        if (access === 'denied') {
          stop(1008, 'Session unavailable')
          return false
        }
        try {
          await (check ??= bounded(() => grant.settled()).finally(() => { check = undefined }))
        } catch (error) {
          if (current()) unavailable({ during: 'authorize' }, error)
          return false
        }
      }
    }

    function refresh() {
      if (!current()) return Promise.resolve()
      return snapshot ??= (async () => {
        if (!await authorize()) return
        const { snapshot: visible, interest, scanner, regionId } = await bounded(() => options.authority.observe(connection))
        if (!await authorize()) return
        const tick = BigInt(visible.tick)
        if (regionId !== shownRegion) {
          shownRegion = regionId
          lastSnapshotTick = catalogRevision = undefined
        }
        if ((lastSnapshotTick !== undefined && tick < lastSnapshotTick) ||
            (catalogRevision !== undefined && visible.catalogRevision !== catalogRevision)) {
          unavailable({ during: 'observe', cause: 'snapshot_out_of_order', tick: visible.tick, lastTick: String(lastSnapshotTick) })
          return
        }
        renewWindow()
        const entities = visible.entities.filter(entity =>
          (entity.kind === 'scanner-contact' ? scanner : interest).has(entity.id))
        if (describedRevision !== visible.catalogRevision) {
          const definition = options.authority.definition?.(visible.catalogRevision)
          if (definition && !send({ version: gameplayVersion, kind: 'world', definition })) return
          describedRevision = visible.catalogRevision
        }
        if (send({ version: gameplayVersion, kind: 'snapshot', tick: visible.tick, epochS: visible.epochS,
          catalogRevision: visible.catalogRevision, entities, ...(visible.self && { self: visible.self }) })) {
          lastSnapshotTick = tick
          catalogRevision = visible.catalogRevision
        }
      })().catch(error => { if (current()) unavailable({ during: 'observe' }, error) }).finally(() => { snapshot = undefined })
    }

    const peer = { attempt, connectionId, refresh, stop, probe, refreshSession: async () => { await authorize() } }
    const replaced = peers.get(accountId)
    peers.set(accountId, peer)
    replaced?.stop(1008, 'Session replaced')
    grant.onDenied(() => { void authorize() })
    log('info', 'core.player_connected', { connectionId, connections: peers.size })
    send({ version: gameplayVersion, kind: 'connected', connectionId })
    renewWindow()
    void refresh()

    socket.on('message', (data, binary) => {
      if (!current()) return
      const now = performance.now()
      budget.arrivals = budget.arrivals.filter(time => now - time < 1000)
      if (binary || budget.queued >= limits.queuedCommands || budget.arrivals.length >= limits.commandsPerSecond) {
        stop(1008, 'Gameplay input limit', 'lost', { cause: binary ? 'binary' : budget.queued >= limits.queuedCommands ? 'queue' : 'rate' })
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
      budget.arrivals.push(now)
      budget.queued++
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
      }).catch(error => { if (current()) unavailable({ during: 'command', intent: command.intent.kind }, error) }).finally(() => { budget.queued-- })
    })
  }

  async function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    if (request.url !== gameplayPath) {
      if (server.listenerCount('upgrade') === 1) rejectUpgrade(socket, 404)
      return
    }
    const client = clientKey(options.clientAddress?.(request) ?? request.socket.remoteAddress ?? '')
    const waitMs = attempts.take(client)
    if (waitMs) {
      logRefusal('client_rate', 'warn', 'core.gameplay_refused', { status: 429, cause: 'client_rate' })
      rejectUpgrade(socket, 429, waitMs)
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
    // Sockets that are closing outlive their player for a moment. They are bounded as well.
    const crowded = sockets.clients.size >= 2 * limits.connections + limits.pendingHandshakes
    if (closing || crowded || !authorityReady()) {
      const cause = closing ? 'closing' : crowded ? 'sockets' : 'owner_not_ready'
      logRefusal(cause, 'warn', 'core.gameplay_refused', { status: 503, cause, connections: peers.size })
      rejectUpgrade(socket, 503)
      return
    }
    const token = cookie({ headers: request.headers, ip: '' }, accessCookie)
    if (!token) { rejectUpgrade(socket, 401); return }
    const release = pending.take(client)
    if (typeof release === 'string') {
      const status = release === 'key' ? 429 : 503, cause = release === 'key' ? 'client_handshakes' : 'handshakes'
      logRefusal(cause, 'warn', 'core.gameplay_refused', { status, cause, pending: pending.used() })
      rejectUpgrade(socket, status, limits.handshakeMs)
      return
    }
    const attempt = ++lastAttempt

    const onSocketError = () => socket.destroy()
    socket.on('error', onSocketError)
    socket.pause()
    handshakes.add(socket)
    const deadline = performance.now() + limits.handshakeMs
    const timeout = setTimeout(() => socket.destroy(), limits.handshakeMs)
    let grant: Grant | null = null, connected = false
    try {
      // The deadline ends the socket. The slot stays taken until the database has answered, so abandoned work stays bounded.
      grant = await options.authenticate(token)
      if (performance.now() >= deadline) socket.destroy()
      if (socket.destroyed || closing) return
      if (!grant) { rejectUpgrade(socket, 401); return }
      if (!authorityReady()) { rejectUpgrade(socket, 503); return }
      if (requested === gameplaySubprotocol) {
        const existing = peers.get(grant.accountId)
        const cause = existing ? existing.attempt > attempt && 'overtaken' : peers.size >= limits.connections && 'full'
        if (cause) {
          logRefusal(cause, 'warn', 'core.gameplay_refused', { status: 503, cause, connections: peers.size })
          rejectUpgrade(socket, 503)
          return
        }
      }
      const admitted = grant
      sockets.handleUpgrade(request, socket, head, client => {
        // A browser cannot read why an upgrade was refused, so an outdated page is told by a close reason.
        // It never becomes the account's connection, so it cannot replace a current page.
        if (requested === gameplaySubprotocol) {
          connected = true
          connect(client, admitted, attempt)
        } else {
          logRefusal('version', 'warn', 'core.gameplay_refused', { cause: 'version', requested, served: gameplaySubprotocol })
          client.on('error', () => client.terminate())
          closeSocket(client, 1008, unsupportedVersion)
        }
        socket.resume()
      })
    } catch (error) {
      logRefusal('handshake', 'error', 'core.gameplay_refused', { status: 503, cause: 'handshake' }, error)
      rejectUpgrade(socket, 503)
    } finally {
      clearTimeout(timeout)
      if (!connected) grant?.release()
      release()
      handshakes.delete(socket)
      socket.off('error', onSocketError)
    }
  }

  const publish = (sees?: (connectionId: string) => boolean) => { for (const peer of peers.values()) if (!sees || sees(peer.connectionId)) void peer.refresh() }
  const unsubscribe = options.authority.onPublished?.(publish)
  const revalidation = setInterval(() => { for (const peer of peers.values()) void peer.refreshSession() }, limits.revalidateMs)
  revalidation.unref()
  const heartbeat = setInterval(() => { for (const peer of peers.values()) peer.probe() }, limits.heartbeatMs)
  heartbeat.unref()
  server.on('upgrade', upgrade)
  return {
    publish,
    close() {
      if (closing) return
      closing = true
      unsubscribe?.()
      clearInterval(revalidation)
      clearInterval(heartbeat)
      server.off('upgrade', upgrade)
      for (const socket of handshakes) socket.destroy()
      for (const peer of peers.values()) peer.stop(1001, 'Core shutting down', 'outage')
      for (const socket of sockets.clients) socket.terminate()
      sockets.close()
    },
  }
}
