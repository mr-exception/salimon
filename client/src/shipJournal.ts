import { cmp, decode, ZERO } from './exact.ts'
import type { JumpNavigation } from './jumpNavigation.ts'

export type ShipEvent = { readonly id: string; readonly tick: number } & (
  { readonly kind: 'departure' | 'arrival' | 'cancelled'; readonly operationId: string; readonly chargeQ: number } |
  { readonly kind: 'wear' | 'repair'; readonly moduleId: string; readonly remaining: string } |
  { readonly kind: 'upgrade'; readonly moduleId: string; readonly property: 'n' | 'durability'; readonly level: number } |
  { readonly kind: 'discovery'; readonly knownId: string } |
  { readonly kind: 'offline' | 'emergency' | 'distress'; readonly result: string; readonly chargeQ: number }
)
export interface ShipJournal { readonly version: 1; readonly events: readonly ShipEvent[] }
export const emptyShipJournal: ShipJournal = { version: 1, events: [] }

const validId = (id: string) => typeof id === 'string' && /^[A-Za-z0-9:_-]{1,160}$/.test(id)
const unsigned = (value: number) => Number.isSafeInteger(value) && value >= 0

function eventRecord(event: ShipEvent, known: ReadonlySet<string>): ShipEvent {
  const { id, tick, kind } = event
  if (!validId(id) || !unsigned(tick)) throw Error('Invalid ship journal identity or tick')
  switch (kind) {
    case 'departure': case 'arrival': case 'cancelled':
      if (!validId(event.operationId) || !unsigned(event.chargeQ)) throw Error('Invalid travel receipt')
      return { id, tick, kind, operationId: event.operationId, chargeQ: event.chargeQ }
    case 'wear': case 'repair':
      if (!validId(event.moduleId) || cmp(decode(event.remaining), ZERO) < 0) throw Error('Invalid module receipt')
      return { id, tick, kind, moduleId: event.moduleId, remaining: event.remaining }
    case 'upgrade':
      if (!validId(event.moduleId) || !unsigned(event.level) || !['n', 'durability'].includes(event.property)) throw Error('Invalid upgrade receipt')
      return { id, tick, kind, moduleId: event.moduleId, property: event.property, level: event.level }
    case 'discovery':
      if (!validId(event.knownId) || !known.has(event.knownId)) throw Error('Discovery unavailable')
      return { id, tick, kind, knownId: event.knownId }
    case 'offline': case 'emergency': case 'distress':
      if (!validId(event.result) || !unsigned(event.chargeQ)) throw Error('Invalid offline receipt')
      return { id, tick, kind, result: event.result, chargeQ: event.chargeQ }
    default: throw Error('Invalid ship event kind')
  }
}

/** Candidates and their journal are published in one revision-bound snapshot. */
export function appendShipEvents(journal: ShipJournal, events: readonly ShipEvent[], known: ReadonlySet<string>): ShipJournal {
  if (journal.version !== 1 || !Array.isArray(journal.events)) throw Error('Invalid ship journal version')
  const records = [...journal.events]
  const stored = new Map(records.map(record => [record.id, record]))
  for (const supplied of events) {
    const event = eventRecord(supplied, known)
    const previous = stored.get(event.id)
    if (previous) {
      if (JSON.stringify(eventRecord(previous, known)) !== JSON.stringify(event)) throw Error('Conflicting ship journal receipt')
      continue
    }
    if (event.tick < (records.at(-1)?.tick ?? 0)) throw Error('Stale ship journal tick')
    stored.set(event.id, event)
    records.push(event)
  }
  return records.length === journal.events.length ? journal : { version: 1, events: records }
}

export function restoreShipJournal(value: unknown, known: ReadonlySet<string>): ShipJournal {
  if (!value || typeof value !== 'object' || Object.keys(value).sort().join() !== 'events,version' ||
      (value as ShipJournal).version !== 1 || !Array.isArray((value as ShipJournal).events)) throw Error('Invalid ship journal')
  const supplied = (value as ShipJournal).events
  const verified = appendShipEvents(emptyShipJournal, supplied, known)
  if (verified.events.length !== supplied.length) throw Error('Duplicate stored ship journal receipt')
  return verified
}

export function journalNavigation(journal: ShipJournal, before: JumpNavigation, after: JumpNavigation, known: ReadonlySet<string>) {
  const tick = after.tick
  const events: ShipEvent[] = []
  for (const receipt of Object.values(after.jump.outcomes)) {
    if (Object.hasOwn(before.jump.outcomes, receipt.id)) continue
    const operationId = receipt.id
    if (receipt.result === 'arrived') {
      events.push({ id: `departure:${operationId}`, tick, kind: 'departure', operationId, chargeQ: 0 },
        { id: `arrival:${operationId}`, tick, kind: 'arrival', operationId, chargeQ: receipt.chargeQ })
    } else events.push({ id: `cancelled:${operationId}`, tick, kind: 'cancelled', operationId, chargeQ: 0 })
  }
  const drive = after.jump.drive
  const old = before.jump.drive
  if (drive?.durability && old?.durability && drive.durability !== old.durability) {
    const kind = cmp(decode(drive.durability), decode(old.durability)) < 0 ? 'wear' : 'repair'
    events.push({ id: `drive-${kind}:${tick}:${after.jump.revision}`, tick, kind, moduleId: drive.id, remaining: drive.durability })
  }
  if (drive) for (const property of ['n', 'durability'] as const) {
    const level = drive.levels[property] ?? 0
    if (level > (old?.levels[property] ?? 0)) {
      events.push({ id: `drive-upgrade:${tick}:${property}`, tick, kind: 'upgrade', property, moduleId: drive.id, level })
    }
  }
  return appendShipEvents(journal, events, known)
}

/** Wrap the normal navigation transition so custody and journal have a common commit boundary. */
export function advanceJournalledNavigation(snapshot: { readonly navigation: JumpNavigation; readonly journal: ShipJournal },
  advance: (opening: JumpNavigation) => JumpNavigation, known: ReadonlySet<string>) {
  const navigation = advance(snapshot.navigation)
  return { navigation, journal: journalNavigation(snapshot.journal, snapshot.navigation, navigation, known) }
}
