export type { Machine } from '../../../core/src/gameplay-network/protocol.ts'
import type { GameplayIntent, GameplayReceipt, GameplayResult, VisibleSnapshot } from '../../../core/src/gameplay-network/protocol.ts'

import type { AboardScout } from './world.ts'

export type OwnState = NonNullable<VisibleSnapshot['self']>

/** Everything a player asks for with an operation ID, except creating a character and leaving the world. */
export type PlayerIntent = Exclude<GameplayIntent, { readonly kind: 'enter' | 'move' | 'walk-to' | 'sync' | 'provision' | 'leave' }>

/** What the ship and inventory panels need from the gameplay connection. */
export interface PanelServer {
  /** False from the moment the connection drops until the first snapshot of the next one. */
  readonly live: boolean
  /** The character's own part of the latest snapshot. It stays as last seen while the connection is down. */
  readonly self: OwnState | undefined
  /** The Scout around the character. It stays as last seen, too. */
  readonly scout: AboardScout | undefined
  subscribe(listener: () => void): () => void
  /** Resolves with the receipt, and rejects when the connection ends before one arrives. */
  request(intent: PlayerIntent, operationId: string): Promise<{ readonly status: GameplayReceipt; readonly result?: GameplayResult }>
}
