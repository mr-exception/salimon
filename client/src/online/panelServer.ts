export type { Machine } from '../../../core/src/gameplay-network/protocol.ts'
import type { GameplayReceipt, GameplayResult, LifecycleIntent, VisibleSnapshot } from '../../../core/src/gameplay-network/protocol.ts'

export type OwnState = NonNullable<VisibleSnapshot['self']>

/** What the ship and inventory panels need from the gameplay connection. */
export interface PanelServer {
  /** False from the moment the connection drops until the first snapshot of the next one. */
  readonly live: boolean
  /** The character's own part of the latest snapshot. It stays as last seen while the connection is down. */
  readonly self: OwnState | undefined
  subscribe(listener: () => void): () => void
  /** Resolves with the receipt, and rejects when the connection ends before one arrives. */
  request(intent: LifecycleIntent, operationId: string): Promise<{ readonly status: GameplayReceipt; readonly result?: GameplayResult }>
}
