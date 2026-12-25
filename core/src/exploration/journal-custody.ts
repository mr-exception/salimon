import { isDeepStrictEqual } from 'node:util'
import type { ClientSession, Db } from 'mongodb'
import type { Run } from '../characters/presence'
import { nonnegative } from '../ship/ship-custody'
import type { WorldPublicationReference } from '../world/catalog'
import { MAX_FIELD_MARKS, MAX_VISITS, recordMark, recordRegionVisit } from './field-marks'
import type { FieldMark, RegionVisit } from './surface-field'

/** One part of a journal. Marks and visits change independently, so each has its own revision. */
interface Entries<Entry> {
  readonly revision: number
  readonly entries: readonly Entry[]
}

/** What one character wrote down, and the surface regions it has really been to, oldest first. */
export interface FieldJournal {
  readonly marks: Entries<FieldMark>
  readonly visits: Entries<RegionVisit>
}

interface JournalRecord extends FieldJournal {
  readonly _id: string
  readonly version: 1
  readonly accountId: string
  readonly publication: WorldPublicationReference
}

export type JournalOwner = Pick<Run, '_id' | 'accountId'>

const empty: FieldJournal = { marks: { revision: 0, entries: [] }, visits: { revision: 0, entries: [] } }
const limits = { marks: MAX_FIELD_MARKS, visits: MAX_VISITS } as const

/** The private journal of each living character. It belongs to the run, so Stasis Transfer keeps it and a new
 * character starts without it. Only its own run can read or change it. The caller holds the region owner's fence. */
export function openFieldJournals(db: Db, publication: WorldPublicationReference) {
  const records = db.collection<JournalRecord>('field_journals')

  async function load({ _id, accountId }: JournalOwner, session: ClientSession) {
    if (!session.inTransaction()) throw Error('Field journals require a transaction')
    if (!await db.collection<Run>('characters').findOne({ _id, accountId, version: 1, status: 'alive' }, { session, projection: { _id: 1 } })) {
      throw Error('Field journal belongs to no living character of this account')
    }
    const row = await records.findOne({ _id }, { session })
    if (row && (row.version !== 1 || row.accountId !== accountId || !isDeepStrictEqual(row.publication, { ...publication }) ||
        (['marks', 'visits'] as const).some(part => !nonnegative(row[part].revision) || row[part].entries.length > limits[part]))) {
      throw Error('Invalid field journal')
    }
    return row
  }

  async function change<Part extends keyof FieldJournal>(owner: JournalOwner, part: Part, session: ClientSession,
    next: (current: FieldJournal[Part]) => FieldJournal[Part]['entries']) {
    const row = await load(owner, session)
    const { marks, visits } = row ?? empty
    const journal: FieldJournal = { marks, visits }
    const revision = journal[part].revision + 1
    const changed = { revision, entries: next(journal[part]) }
    if (!row) {
      const { _id, accountId } = owner
      await records.insertOne({ _id, version: 1, accountId, publication: { ...publication }, ...journal, [part]: changed }, { session })
    } else if ((await records.updateOne({ _id: owner._id, [`${part}.revision`]: journal[part].revision },
      { $set: { [part]: changed } }, { session })).modifiedCount !== 1) throw Error('Field journal changed')
    return revision
  }

  return {
    async read(owner: JournalOwner, session: ClientSession): Promise<FieldJournal> {
      const { marks, visits } = await load(owner, session) ?? empty
      return { marks, visits }
    },

    /** Add one deliberate mark, or update the one with the same identity. */
    keep: (owner: JournalOwner, mark: FieldMark, session: ClientSession) =>
      change(owner, 'marks', session, ({ entries }) => recordMark(entries, mark)),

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
