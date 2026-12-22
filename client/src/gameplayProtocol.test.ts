import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decodeGameplayCommand, decodeGameplayMessage, encodeGameplayCommand, encodeGameplayMessage,
} from '../../core/src/gameplay-network/protocol.ts'

test('browser and Core use the same lossless gameplay wire codec', () => {
  const snapshot = {
    version: 1, kind: 'snapshot', tick: '90071992547409931234', catalogRevision: 'world-v1',
    entities: [{
      id: 'moving-scout', kind: 'ship', revision: '90071992547409931221',
      position: { frameId: 'inertial', cells: ['9900000000000000123', '-9007199254740998', '0'],
        offsets: ['-1.00000000000000005', '1e-32', '0'] },
    }],
  } as const
  assert.deepEqual(decodeGameplayMessage(encodeGameplayMessage(snapshot)), snapshot)
  const command = {
    version: 1, kind: 'command', sequence: '90071992547409931224', operationId: 'attempt-1',
    intent: { kind: 'interact', targetId: 'target-1' },
  } as const
  assert.deepEqual(decodeGameplayCommand(encodeGameplayCommand(command)), command)
  assert.throws(() => decodeGameplayMessage(JSON.stringify({ ...snapshot, version: 2 })), /Unsupported/)
  assert.throws(() => decodeGameplayMessage(JSON.stringify({ ...snapshot, owner: 'server-only' })), /Invalid/)
  assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...command, sessionId: 'client-selected' })), /Invalid/)
  assert.throws(() => decodeGameplayCommand(JSON.stringify({ ...command, intent: { ...command.intent, health: 1 } })), /Invalid/)
})
