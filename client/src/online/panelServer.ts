export type { Machine } from '../../../core/src/gameplay-network/protocol.ts'
import type { GameplayIntent, GameplayReceipt, GameplayResult, VisibleSnapshot } from '../../../core/src/gameplay-network/protocol.ts'

import type { Point2 } from '../../../core/src/movement/scout-geometry.ts'
import type { Ground } from './notebook.ts'
import type { AboardScout, OnlineView } from './world.ts'
import type { PublishedWorld } from './worlds.ts'

export type OwnState = NonNullable<VisibleSnapshot['self']>

/** Questions about the character's own notebook and chart. They change nothing in the world and carry no operation ID. */
export type QuickIntent = Extract<GameplayIntent, { readonly kind: 'read-notebook' | 'read-chart' | 'follow-marker' }>

/** Everything a player asks for with an operation ID, except creating a character and leaving the world. */
export type PlayerIntent = Exclude<GameplayIntent, { readonly kind: 'enter' | 'move' | 'walk-to' | 'approach' | 'sync' | 'provision' | 'leave' | QuickIntent['kind'] }>

/** What this page knows about the character's pod. Entering tells it first, and every snapshot after that. The rest comes from Core's answers. */
export interface PodBinding {
  /** The assigned pod, or null without one. */
  readonly podId: string | null
  /** The character's own transfer code. Core tells it once, and it is never stored. */
  readonly code?: { readonly text: string; readonly expiresAt: string }
  /** The pod offer that the character accepted without moving yet. */
  readonly approvedId?: string
}

/** Someone nearby. Characters have no public name, so only the place tells them apart. */
export interface Partner {
  readonly id: string
  /** From the player's own character, on the screen. */
  readonly direction: Point2
}

/** What the ship and inventory panels need from the gameplay connection. */
export interface PanelServer {
  /** False from the moment the connection drops until the first snapshot of the next one. */
  readonly live: boolean
  /** The character's own part of the latest snapshot. It stays as last seen while the connection is down. */
  readonly self: OwnState | undefined
  /** Core's time in that snapshot. The clock of the computer can be wrong. */
  readonly clock: Pick<OnlineView, 'tick' | 'epochS'> | undefined
  /** The planet on which the character is. It changes when the character moves into a pod on another one. */
  readonly world: PublishedWorld | undefined
  /** The Scout around the character. It stays as last seen, too. */
  readonly scout: AboardScout | undefined
  /** The ground that the character stands on, outdoors only. */
  readonly ground: Ground | undefined
  /** Everyone near enough to trade with. */
  readonly partners: readonly Partner[]
  /** Known since the character entered. */
  readonly binding: PodBinding | undefined
  subscribe(listener: () => void): () => void
  /** A new name for one operation. A repeated request keeps its name. */
  newOperationId(): string
  /** Resolves with the receipt, and rejects when the connection ends before one arrives. */
  request(intent: PlayerIntent, operationId: string): Promise<{ readonly status: GameplayReceipt; readonly result?: GameplayResult }>
}
