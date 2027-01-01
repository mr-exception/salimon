import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import type { Run } from '../characters/presence'
import { nonnegative } from '../ship/ship-custody'
import type { WorldPublicationReference } from '../world/catalog'
import { MAX_ROUTES, type ObservedRoute } from './chart.ts'
import { MAX_FIELD_MARKS, MAX_VISITS, recordMark, recordRegionVisit } from './field-marks'
import type { FieldMark, RegionVisit } from './surface-field'

/** One part of a journal. Marks, visits and routes change independently, so each has its own revision. */
interface Entries<Entry> {
  readonly revision: number
  readonly entries: readonly Entry[]
}

/** What one character wrote down, and the surface regions it has really been to, oldest first. Routes are in the order of recording. */
export interface FieldJournal {
  readonly marks: Entries<FieldMark>
  readonly visits: Entries<RegionVisit>
  readonly routes: Entries<ObservedRoute>
}

/** Records from before routes have none. */
interface JournalRecord extends Omit<FieldJournal, 'routes'>, Partial<Pick<FieldJournal, 'routes'>> {
  readonly _id: string
  readonly version: 1
  readonly accountId: string
  readonly publication: WorldPublicationReference
}

export type JournalOwner = Pick<Run, '_id' | 'accountId'>

const nothing = { revision: 0, entries: [] }
const limits = { marks: MAX_FIELD_MARKS, visits: MAX_VISITS, routes: MAX_ROUTES } as const
const contents = (row: JournalRecord | null): FieldJournal => ({ marks: row?.marks ?? nothing, visits: row?.visits ?? nothing, routes: row?.routes ?? nothing })

/** The private journal of each living character. It belongs to the run, so Stasis Transfer keeps it and a new
 * character starts without it. Only its own run can read or change it. The caller holds the region owner's fence.
 * A journal names the world that it began in, which can be any of those that run. */
export function openFieldJournals(db: Db, publication: WorldPublicationReference, worlds: readonly WorldPublicationReference[] = [publication]) {
  const records = db.collection<JournalRecord>('field_journals')

  async function load({ _id, accountId }: JournalOwner, session: ClientSession) {
    if (!session.inTransaction()) throw Error('Field journals require a transaction')
    if (!await db.collection<Run>('characters').findOne({ _id, accountId, version: 1, status: 'alive' }, { session, projection: { _id: 1 } })) {
      throw Error('Field journal belongs to no living character of this account')
    }
    const row = await records.findOne({ _id }, { session })
    if (row && (row.version !== 1 || row.accountId !== accountId || !worlds.some(world => isDeepStrictEqual(row.publication, { ...world })) ||
        (['marks', 'visits', 'routes'] as const).some(part => {
          const { revision, entries } = part === 'routes' ? row.routes ?? nothing : row[part]
          return !nonnegative(revision) || !Array.isArray(entries) || entries.length > limits[part]
        }))) {
      throw Error('Invalid field journal')
    }
    return row
  }

  async function change<Part extends keyof FieldJournal>(owner: JournalOwner, part: Part, session: ClientSession,
    next: (current: FieldJournal[Part]) => FieldJournal[Part]['entries']) {
    const row = await load(owner, session)
    const journal = contents(row)
    const revision = journal[part].revision + 1
    const changed = { revision, entries: next(journal[part]) }
    if (!row) {
      const { _id, accountId } = owner
      await records.insertOne({ _id, version: 1, accountId, publication: { ...publication }, ...journal, [part]: changed }, { session })
    } else if ((await records.updateOne({ _id: owner._id, [`${part}.revision`]: row[part] ? journal[part].revision : { $exists: false } },
      { $set: { [part]: changed } }, { session })).modifiedCount !== 1) throw Error('Field journal changed')
    return revision
  }

  return {
    async read(owner: JournalOwner, session: ClientSession): Promise<FieldJournal> {
      return contents(await load(owner, session))
    },

    /** Add one deliberate mark, or update the one with the same identity. */
    keep: (owner: JournalOwner, mark: FieldMark, session: ClientSession) =>
      change(owner, 'marks', session, ({ entries }) => recordMark(entries, mark)),

    /** Add one route to the list that the player saw. A full journal refuses it and never drops an old one. */
    async route(owner: JournalOwner, observed: number, route: Omit<ObservedRoute, 'id'>, session: ClientSession) {
      const entry: ObservedRoute = { id: `route:${observed + 1}`, ...route }
      const revision = await change(owner, 'routes', session, ({ revision, entries }) => {
        if (revision !== observed) throw Error('Stale route list')
        if (entries.length >= MAX_ROUTES) throw Error('Route list full')
        return [...entries, entry]
      })
      return { revision, route: entry }
    },

    /** Add a region that the character has entered since the observed revision. */
    visit: (owner: JournalOwner, observed: number, visit: RegionVisit, session: ClientSession) =>
      change(owner, 'visits', session, ({ revision, entries }) => {
        if (revision !== observed) throw Error('Stale visit history')
        const next = recordRegionVisit(entries, visit)
        if (next === entries) throw Error('Character is still in the same region')
        return next
      }),
  }
}
