import type { LifecycleFrame } from '../characters/run-persistence'
import type { GameplayIntent, LifecycleIntent } from '../gameplay-network/protocol'
import type { PhysicalChunk } from '../simulation/checkpoints'
import type { SimulationCommand, SimulationTick } from '../simulation/scheduler'

/** One living online character's place in the world. */
export interface Avatar {
  readonly runId: string
  readonly accountId: string
  readonly actorId: string
  readonly sessionId: string
  readonly connectionId: string
  readonly presenceRevision: number
  /** Owner activation that attached this avatar. Any other owner has no connection for it. */
  readonly fence: number
  readonly frame: LifecycleFrame
  readonly grace?: { readonly expiresAtTick: string }
  readonly transferRequest?: { readonly proposalId: string; readonly expiresAt: string }
}

export interface LandedShip {
  readonly shipId: string
  readonly frame: LifecycleFrame
}

interface Admission {
  readonly accountId: string
  readonly sessionId: string
  readonly connectionId: string
}

export type LifecycleRequest =
  | Admission & { readonly kind: 'intent'; readonly token: string; readonly operationId: string;
      readonly intent: LifecycleIntent | Extract<GameplayIntent, { kind: 'enter' }> }
  | { readonly kind: 'lost' | 'outage'; readonly connectionId: string }

type AvatarEvent = { readonly kind: 'disconnect' | 'expire'; readonly avatar: Avatar }

export interface LifecycleEffect {
  readonly request: Extract<LifecycleRequest, { kind: 'intent' }> | AvatarEvent
  /** Physical facts at the causal tick. No other lifecycle outcome can settle before this one. */
  readonly world: World
}

export interface World {
  readonly avatars: Readonly<Record<string, Avatar>>
  readonly ships: Readonly<Record<string, LandedShip>>
}

export interface OnlineState extends World {
  readonly queue: readonly LifecycleRequest[]
}

/** Durable recovery overlay for one lifecycle outcome. */
export interface WorldChange {
  readonly avatars?: readonly Avatar[]
  readonly removed?: readonly string[]
  readonly ships?: readonly LandedShip[]
}

/** Lifecycle outcomes settle one at a time, so every effect sees the preceding one. */
export const lifecycleScope = 'character-lifecycle'
export const emptyWorld: OnlineState = { avatars: {}, ships: {}, queue: [] }

export const inWorld = (avatar: Avatar | undefined, fence: number): avatar is Avatar => avatar?.fence === fence

/** Landed Scouts and standing avatars rest on their support frames. Movement extends this step. */
export function stepOnline(state: Readonly<OnlineState>, tick: SimulationTick,
  commands: readonly SimulationCommand<LifecycleRequest>[], blocked: ReadonlySet<string>) {
  const queue = [...state.queue, ...commands.map(entry => entry.command)]
  if (blocked.has(lifecycleScope)) return { state: { ...state, queue }, effects: [] }
  const { ships } = state
  let { avatars } = state
  let request: LifecycleEffect['request'] | undefined
  const expired = Object.values(avatars).find(avatar => inWorld(avatar, tick.fence) && avatar.grace &&
    BigInt(tick.tick) >= BigInt(avatar.grace.expiresAtTick))
  if (expired) request = { kind: 'expire', avatar: expired }
  while (!request && queue.length) {
    const next = queue.shift()!
    if (next.kind === 'intent') { request = next; continue }
    const avatar = Object.values(avatars).find(entry =>
      inWorld(entry, tick.fence) && !entry.grace && entry.connectionId === next.connectionId)
    if (!avatar) continue
    if (next.kind === 'lost') request = { kind: 'disconnect', avatar }
    // Core dropped the connection. Withdraw the avatar as a restart would, with no grace and no loss.
    else avatars = { ...avatars, [avatar.runId]: { ...avatar, fence: 0 } }
  }
  return { state: { avatars, ships, queue },
    effects: request ? [{ entities: [lifecycleScope], payload: { request, world: { avatars, ships } } }] : [] }
}

export function applyChange(state: OnlineState, change: WorldChange): OnlineState {
  const avatars = { ...state.avatars }
  const ships = { ...state.ships }
  for (const avatar of change.avatars ?? []) avatars[avatar.runId] = avatar
  for (const runId of change.removed ?? []) delete avatars[runId]
  for (const ship of change.ships ?? []) ships[ship.shipId] = ship
  return { ...state, avatars, ships }
}

const codecVersion = 1
const chunkNames = { ships: 'landed-scouts', characters: 'avatars', 'planetary-regions': 'starter-zone',
  scheduler: 'lifecycle' } as const

const sorted = <T>(entries: Readonly<Record<string, T>>) =>
  Object.keys(entries).sort().map(key => entries[key]!)

export function captureOnline(state: Readonly<OnlineState>): PhysicalChunk[] {
  const contents = { ships: sorted(state.ships), characters: sorted(state.avatars), 'planetary-regions': [], scheduler: [] }
  return (Object.keys(chunkNames) as (keyof typeof chunkNames)[]).map(kind => ({ kind, name: chunkNames[kind],
    payload: Buffer.from(JSON.stringify({ version: codecVersion, entries: contents[kind] })).toString('base64') }))
}

export function restoreOnline(chunks: readonly PhysicalChunk[]): OnlineState {
  const names = Object.entries(chunkNames)
  if (chunks.length !== names.length) throw Error('Unsupported online region checkpoint')
  const entries = names.map(([kind, name]) => {
    const chunk = chunks.find(value => value.kind === kind && value.name === name)
    const value = chunk && JSON.parse(Buffer.from(chunk.payload, 'base64').toString('utf8')) as
      { version: number; entries: unknown[] }
    if (value?.version !== codecVersion || !Array.isArray(value.entries)) throw Error('Unsupported online region checkpoint')
    return value.entries
  })
  const ships = entries[0] as LandedShip[]
  const avatars = entries[1] as Avatar[]
  return { ships: Object.fromEntries(ships.map(ship => [ship.shipId, ship])),
    avatars: Object.fromEntries(avatars.map(avatar => [avatar.runId, avatar])), queue: [] }
}
