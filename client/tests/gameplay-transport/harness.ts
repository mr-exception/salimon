// Separate test build only. It shows authoritative snapshots without prediction or interpolation.
import {
  decodeGameplayMessage, encodeGameplayCommand, gameplayPath, gameplaySubprotocol, gameplayVersion,
  type GameplayIntent, type GameplayMessage, type VisibleEntity, type VisibleSnapshot,
} from '../../../core/src/gameplay-network/protocol.ts'
import { SCOUT_ENTRY_DOOR, SCOUT_FIXTURES } from '../../../core/src/movement/scout-geometry.ts'
import { WALK_RADIUS_M } from '../../../core/src/movement/surface-physics.ts'

export type Receipt = Extract<GameplayMessage, { kind: 'receipt' }>
export interface Placed {
  readonly frameId: string
  /** Exact offsets as sent by Core. */
  readonly offsets: string
  /** Metres from the zone centre. */
  readonly ground: readonly [number, number]
  readonly posture?: VisibleEntity['posture']
  readonly door?: VisibleEntity['door']
  readonly deposit?: VisibleEntity['deposit']
}
export interface Frame {
  readonly tick: number
  readonly acknowledged: string
  readonly self?: VisibleSnapshot['self']
  readonly entities: Readonly<Record<string, Placed>>
}
export interface Harness {
  readonly journal: readonly Frame[]
  readonly stale: number
  readonly sent: string
  readonly closed: number | null
  connect(): Promise<void>
  send(intent: GameplayIntent): Promise<Receipt>
}
declare global { interface Window { harness: Harness } }

const canvas = document.querySelector<HTMLCanvasElement>('#map')!
const status = document.querySelector<HTMLPreElement>('#status')!
const operations = new Set<GameplayIntent['kind']>(['enter', 'move', 'walk-to', 'approach', 'sync'])
const waiting = new Map<string, (receipt: Receipt) => void>()
const held = new Set<string>()
let journal: Frame[] = []
let socket: WebSocket | undefined
let sequence = 0
let stale = 0
let closed: number | null = null
let note = ''
let operationWindow = ''

function place(entities: readonly VisibleEntity[]): Record<string, Placed> {
  // The planet axes meet the flat starter ground at the zone centre, so x and z are ground metres.
  const at = ({ position: { offsets } }: VisibleEntity) => [Number(offsets[0]), Number(offsets[2])] as const
  return Object.fromEntries(entities.map(entity => {
    const { frameId, offsets } = entity.position
    const [x, z] = at(entity)
    const ship = frameId.startsWith('ship:') ? entities.find(({ id }) => id === frameId.slice(5)) : undefined
    if (frameId.startsWith('ship:') && !ship) throw Error('Snapshot names a ship that it does not hold')
    const [shipX, shipZ] = ship ? at(ship) : [0, 0]
    const { posture, door, deposit } = entity
    return [entity.id, { frameId, offsets: offsets.join(), ground: [shipX + x, shipZ + z], posture, door, deposit }]
  }))
}

function receive(message: GameplayMessage) {
  if (message.kind === 'receipt') {
    waiting.get(message.sequence)?.(message)
    waiting.delete(message.sequence)
  }
  if (message.kind === 'window') operationWindow = message.window
  if (message.kind !== 'snapshot') return
  const tick = Number(message.tick)
  // A late snapshot never replaces a newer one.
  if (tick < (journal.at(-1)?.tick ?? 0)) { stale++; return }
  journal.push({ tick, acknowledged: message.self?.lastProcessedInputSequence ?? '0', self: message.self, entities: place(message.entities) })
  draw()
}

function connect() {
  sequence = 0
  journal = []
  closed = null
  waiting.clear()
  const next = socket = new WebSocket(location.origin.replace('http', 'ws') + gameplayPath, gameplaySubprotocol)
  next.onclose = ({ code }) => { if (next === socket) { closed = code; draw() } }
  return new Promise<void>((resolve, reject) => {
    next.onmessage = ({ data }) => {
      if (next !== socket) return
      const message = decodeGameplayMessage(data as string)
      receive(message)
      // Operations need the window, so the connection is only useful from here on.
      if (message.kind === 'window') resolve()
    }
    next.onerror = () => reject(Error('Gameplay connection failed'))
  })
}

function send(intent: GameplayIntent) {
  const id = String(++sequence)
  const receipt = new Promise<Receipt>(resolve => waiting.set(id, resolve))
  socket!.send(encodeGameplayCommand({ version: gameplayVersion, kind: 'command', sequence: id, intent,
    ...(!operations.has(intent.kind) && { operationId: operationWindow + ':' + crypto.randomUUID() }) }))
  void receipt.then(({ status }) => { note = `${intent.kind} ${status}` })
  return receipt
}

function steer() {
  const axis = (positive: string, negative: string) => Number(held.has(positive)) - Number(held.has(negative))
  void send({ kind: 'move', x: axis('d', 'a'), y: axis('s', 'w') })
}
addEventListener('keydown', ({ key, repeat }) => {
  if (repeat || !'wasd'.includes(key)) return
  held.add(key)
  steer()
})
addEventListener('keyup', ({ key }) => { if (held.delete(key)) steer() })

function draw() {
  const context = canvas.getContext('2d')!
  const frame = journal.at(-1)
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.fillStyle = '#1d2f36'
  context.fillRect(0, 0, canvas.width, canvas.height)
  const own = frame?.self && frame.entities[frame.self.characterId]
  if (frame && own) {
    // Fit everything that this player sees.
    const reach = Math.max(12, ...Object.values(frame.entities).flatMap(({ ground }) =>
      ground.map((value, axis) => Math.abs(value - own.ground[axis]!) + 7)))
    const scale = canvas.width / 2 / reach
    context.setTransform(scale, 0, 0, scale, canvas.width / 2 - own.ground[0] * scale, canvas.height / 2 - own.ground[1] * scale)
    for (const { ground: [x, y], door } of Object.values(frame.entities)) {
      if (!door) continue
      context.fillStyle = '#8fa7b0'
      for (const box of SCOUT_FIXTURES) context.fillRect(x + box.x - box.halfWidth, y + box.y - box.halfHeight, box.halfWidth * 2, box.halfHeight * 2)
      context.fillStyle = door === 'closed' ? '#e2574c' : '#3f7d5a'
      const { halfWidth, halfHeight } = SCOUT_ENTRY_DOOR
      context.fillRect(x + SCOUT_ENTRY_DOOR.x - halfWidth, y + SCOUT_ENTRY_DOOR.y - halfHeight, halfWidth * 2, halfHeight * 2)
    }
    for (const { ground: [x, y], deposit } of Object.values(frame.entities)) {
      if (!deposit) continue
      context.fillStyle = deposit.remaining ? '#c58bd6' : '#5a5060'
      context.fillRect(x - .65, y - .65, 1.3, 1.3)
    }
    for (const [id, { ground: [x, y], posture }] of Object.entries(frame.entities)) {
      if (!posture) continue
      context.fillStyle = id === frame.self!.characterId ? '#ffd166' : '#6fd3ff'
      context.beginPath()
      context.arc(x, y, Math.max(WALK_RADIUS_M, 9 / scale), 0, Math.PI * 2)
      context.fill()
    }
  }
  status.textContent = [
    closed === null ? 'connected' : `closed ${closed}`,
    `tick ${frame?.tick ?? '-'}`,
    `input ${frame?.acknowledged ?? '-'} of ${sequence}`,
    `late snapshots dropped ${stale}`,
    `frame ${own?.frameId.split(':')[0] ?? '-'}`,
    `posture ${own?.posture ?? '-'}`,
    `characters ${Object.values(frame?.entities ?? {}).filter(({ posture }) => posture).length}`,
    `route ${frame?.self?.route ?? '-'}`,
    `last request ${note || '-'}`,
    '', 'yellow: you', 'blue: other player', 'green: open door', 'red: closed door', 'purple: outcrop',
  ].join('\n')
}

window.harness = {
  get journal() { return journal },
  get stale() { return stale },
  get sent() { return String(sequence) },
  get closed() { return closed },
  connect, send,
}
draw()
