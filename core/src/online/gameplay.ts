import { createHash, randomUUID } from 'node:crypto'
import type { Db } from 'mongodb'
import type { Clock } from '../accounts/lifecycle'
import type { ConnectionEnd, GameplayAuthority, GameplayConnection, GameplayTransport } from '../gameplay-network/gateway'
import { isLifecycleIntent, type GameplayResult, type VisibleEntity } from '../gameplay-network/protocol'
import type { CheckpointedRegion } from '../simulation/checkpoint-runtime'
import type { openCheckpointedSimulation } from '../simulation/runtime'
import { starterWorldPublication } from '../world/catalog'
import { openOnlineRegion } from './region'
import { inWorld, lifecycleScope, type LifecycleEffect, type LifecycleRequest, type OnlineCommand, type OnlineState, type World } from './region-state'

type Simulation = Awaited<ReturnType<typeof openCheckpointedSimulation>>
type Region = CheckpointedRegion<OnlineState, OnlineCommand, LifecycleEffect>
type Frame = World['ships'][string]['frame']
type Reply = Exclude<Awaited<ReturnType<GameplayAuthority['admit']>>, string>

interface OnlineGameplayOptions {
  readonly transferKey: Uint8Array
  readonly limits: GameplayTransport['limits']
  readonly graceSeconds?: number
  readonly clock?: Clock
}

const frameId = (frame: Frame) => (frame.kind === 'ship-local' ? 'ship:' : 'planet:') +
  (frame.kind === 'ship-local' ? frame.supportId : frame.regionId)

function visible(kind: 'character' | 'ship', id: string, revision: number, frame: Frame): VisibleEntity {
  const [x, y, z] = frame.position.map(metres => String(metres === 0 ? 0 : metres)) as [string, string, string]
  // Support-local positions stay inside the origin cell of their frame.
  return { id, kind, revision: String(revision), position: { frameId: frameId(frame), cells: ['0', '0', '0'], offsets: [x, y, z] } }
}

/** Bind authenticated gameplay connections to canonical characters in the live starter region. */
export async function openOnlineGameplay(db: Db, options: OnlineGameplayOptions,
  open: (region: Region) => Promise<Simulation>) {
  const waiting = new Map<string, (reply: Reply) => void>()
  const ended = new Map<string, Extract<LifecycleRequest, { kind: 'lost' | 'outage' }>>()
  const attached = new Set<string>()
  /** Connections whose character is in the world. */
  const playing = new Set<string>()
  const listeners = new Set<() => void>()
  let view: { readonly tick: string; readonly fence: number; readonly world: OnlineState } | undefined

  const region = await openOnlineRegion(db, {
    ...options,
    checkpointAgeMs() {
      const metrics = simulation.metrics()[region.id]
      return metrics && 'checkpointAgeMs' in metrics ? Number(metrics.checkpointAgeMs) : Infinity
    },
    settled(token, { accepted, result }) {
      waiting.get(token)?.({ status: accepted ? 'accepted' : 'rejected', ...(result && { result: result as GameplayResult }) })
      waiting.delete(token)
    },
    published(tick, state) {
      view = { ...tick, world: state }
      reportEnded()
      for (const listener of listeners) listener()
    },
  })
  const simulation = await open(region)

  /** A connection end must reach the owner even if admission is briefly full. */
  function reportEnded() {
    for (const [connectionId, request] of ended) {
      try { simulation.admit(region.id, request, [lifecycleScope]) } catch { return }
      ended.delete(connectionId)
    }
  }

  function attach({ connectionId, signal }: GameplayConnection) {
    if (attached.has(connectionId)) return
    attached.add(connectionId)
    signal.addEventListener('abort', () => {
      attached.delete(connectionId)
      playing.delete(connectionId)
      ended.set(connectionId, { kind: signal.reason as ConnectionEnd, connectionId })
      reportEnded()
    }, { once: true })
  }

  const authority: GameplayAuthority = {
    ready: () => simulation.ready() && view !== undefined,

    async admit(connection, { intent, sequence, operationId }) {
      if (!connection.current()) return 'rejected'
      const { accountId, sessionId, connectionId } = connection
      if (intent.kind === 'move') {
        if (!playing.has(connectionId)) return 'rejected'
        // Walking never waits for a lifecycle request to settle.
        try {
          simulation.admit(region.id, { kind: 'move', connectionId, sequence, direction: [intent.x, intent.y] }, ['walk:' + connectionId])
        } catch { return 'unavailable' }
        return 'accepted'
      }
      if (intent.kind !== 'enter' && !isLifecycleIntent(intent)) return 'rejected'
      const token = randomUUID()
      const reply = new Promise<Reply>(resolve => waiting.set(token, resolve))
      try {
        simulation.admit(region.id, { kind: 'intent', token, accountId, sessionId, connectionId, intent,
          // Entry belongs to one connection. Every other operation can be retried from a later one.
          operationId: createHash('sha256').update(JSON.stringify(intent.kind === 'enter'
            ? ['enter', connectionId, sequence] : ['client', operationId])).digest('hex') }, [lifecycleScope])
      } catch {
        waiting.delete(token)
        return 'unavailable'
      }
      attach(connection)
      const { status, result } = await reply
      if (status === 'accepted' && !connection.signal.aborted) {
        if (intent.kind === 'enter' && result && 'frame' in result) playing.add(connectionId)
        if (intent.kind === 'leave' || intent.kind === 'confirm-logout') playing.delete(connectionId)
      }
      return { status, ...(result && { result }) }
    },

    async observe({ accountId, connectionId }) {
      if (!view) throw Error('Online world has not been published')
      const { tick, fence, world: { avatars, ships, walks } } = view
      const present = Object.values(avatars).filter(avatar => inWorld(avatar, fence))
      const own = present.find(avatar => avatar.accountId === accountId && avatar.connectionId === connectionId && !avatar.grace)
      const snapshot = { tick, catalogRevision: starterWorldPublication.revision }
      if (!own) return { snapshot: { ...snapshot, entities: [] }, interest: new Set(), scanner: new Set() }
      // A character observes its own support frame and the ship carrying it.
      const frame = frameId(own.frame)
      const entities = [
        ...present.filter(avatar => frameId(avatar.frame) === frame)
          .map(avatar => visible('character', avatar.runId, avatar.presenceRevision, avatar.frame)),
        ...Object.values(ships).filter(ship => frameId(ship.frame) === frame ||
          own.frame.kind === 'ship-local' && own.frame.supportId === ship.shipId)
          .map(ship => visible('ship', ship.shipId, 0, ship.frame)),
      ]
      return { snapshot: { ...snapshot, entities, self: { characterId: own.runId,
        lastProcessedInputSequence: walks[own.runId]?.connectionId === connectionId ? walks[own.runId]!.sequence : '0',
        ...(own.transferRequest && { transferRequest: own.transferRequest }) } },
      interest: new Set(entities.map(entity => entity.id)), scanner: new Set() }
    },

    onPublished(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return { simulation, transport: { authority, limits: options.limits } satisfies GameplayTransport }
}
