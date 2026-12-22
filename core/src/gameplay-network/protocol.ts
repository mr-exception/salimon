/** Browser and Core share this codec. Coordinate components and revisions remain strings on the wire. */
export const gameplayVersion = 1
export const gameplaySubprotocol = 'salimon.gameplay.v1'
export const gameplayPath = '/api/v1/gameplay'

export type GameplayIntent =
  | { readonly kind: 'move'; readonly x: number; readonly y: number }
  | { readonly kind: 'interact'; readonly targetId: string }
  | { readonly kind: 'sync' }

export interface GameplayCommand {
  readonly version: 1
  readonly kind: 'command'
  readonly sequence: string
  readonly intent: GameplayIntent
  readonly operationId?: string
}

type Triple = readonly [string, string, string]

export interface VisibleEntity {
  readonly id: string
  readonly kind: 'character' | 'ship' | 'object' | 'scanner-contact'
  readonly revision: string
  readonly position: {
    readonly frameId: string
    readonly cells: Triple
    readonly offsets: Triple
  }
}

export interface VisibleSnapshot {
  readonly tick: string
  readonly catalogRevision: string
  readonly entities: readonly VisibleEntity[]
}

export type GameplayReceipt = 'accepted' | 'rejected' | 'unavailable'

export type GameplayMessage =
  | { readonly version: 1; readonly kind: 'connected'; readonly connectionId: string }
  | ({ readonly version: 1; readonly kind: 'snapshot' } & VisibleSnapshot)
  | { readonly version: 1; readonly kind: 'receipt'; readonly sequence: string;
      readonly status: GameplayReceipt; readonly operationId?: string }
  | { readonly version: 1; readonly kind: 'unavailable' }

type Fields = Record<string, unknown>
const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(value)
const counter = (value: unknown) => typeof value === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(value)
const cell = (value: unknown) => typeof value === 'string' && /^-?(0|[1-9][0-9]{0,39})$/.test(value) && value !== '-0'
const coordinate = (value: unknown) => typeof value === 'string' &&
  /^-?(0|[1-9][0-9]{0,39})(\.[0-9]{1,40})?([eE][+-]?[0-9]{1,3})?$/.test(value)
const axis = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1

function fields(value: unknown): Fields | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null
}

function exact(value: Fields, expected: readonly string[]) {
  return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key))
}

function readIntention(value: unknown): GameplayIntent {
  const intent = fields(value)
  if (intent?.kind === 'move' && exact(intent, ['kind', 'x', 'y']) && axis(intent.x) && axis(intent.y)) {
    return intent as unknown as GameplayIntent
  }
  if (intent?.kind === 'interact' && exact(intent, ['kind', 'targetId']) && id(intent.targetId)) {
    return intent as unknown as GameplayIntent
  }
  if (intent?.kind === 'sync' && exact(intent, ['kind'])) return { kind: 'sync' }
  throw Error('Invalid gameplay intent')
}

export function decodeGameplayCommand(text: string): GameplayCommand {
  const value = fields(JSON.parse(text))
  if (!value || value.version !== gameplayVersion || value.kind !== 'command' ||
      !counter(value.sequence) || value.sequence === '0') throw Error('Invalid gameplay command')
  const intent = readIntention(value.intent)
  const base = ['version', 'kind', 'sequence', 'intent']
  if (intent.kind === 'interact'
    ? !exact(value, [...base, 'operationId']) || !id(value.operationId)
    : !exact(value, base)) throw Error('Invalid gameplay command identity')
  return value as unknown as GameplayCommand
}

export function encodeGameplayCommand(command: GameplayCommand) {
  const text = JSON.stringify(command)
  decodeGameplayCommand(text)
  return text
}

const triple = (value: unknown, validate: (part: unknown) => boolean) =>
  Array.isArray(value) && value.length === 3 && value.every(validate)

function validEntity(value: unknown) {
  const entity = fields(value)
  if (!entity || !exact(entity, ['id', 'kind', 'revision', 'position']) || !id(entity.id) ||
      !counter(entity.revision) || !['character', 'ship', 'object', 'scanner-contact'].includes(entity.kind as string)) return false
  const position = fields(entity.position)
  return position && exact(position, ['frameId', 'cells', 'offsets']) && id(position.frameId) &&
    triple(position.cells, cell) && triple(position.offsets, coordinate)
}

export function decodeGameplayMessage(text: string): GameplayMessage {
  const value = fields(JSON.parse(text))
  if (!value || value.version !== gameplayVersion) throw Error('Unsupported gameplay message')
  const envelope = ['version', 'kind']
  switch (value.kind) {
    case 'connected':
      if (exact(value, [...envelope, 'connectionId']) && id(value.connectionId)) {
        return value as unknown as GameplayMessage
      }
      break
    case 'snapshot':
      if (exact(value, [...envelope, 'tick', 'catalogRevision', 'entities']) && counter(value.tick) &&
          id(value.catalogRevision) && Array.isArray(value.entities) && value.entities.every(validEntity) &&
          new Set(value.entities.map(entity => entity.id)).size === value.entities.length) {
        return value as unknown as GameplayMessage
      }
      break
    case 'receipt': {
      const expected = [...envelope, 'sequence', 'status']
      if (Object.hasOwn(value, 'operationId')) expected.push('operationId')
      if (exact(value, expected) && counter(value.sequence) && value.sequence !== '0' &&
          ['accepted', 'rejected', 'unavailable'].includes(value.status as string) &&
          (!expected.includes('operationId') || id(value.operationId))) return value as unknown as GameplayMessage
      break
    }
    case 'unavailable':
      if (exact(value, envelope)) return { version: gameplayVersion, kind: 'unavailable' }
      break
  }
  throw Error('Invalid gameplay message')
}

export function encodeGameplayMessage(message: GameplayMessage) {
  const text = JSON.stringify(message)
  decodeGameplayMessage(text)
  return text
}
