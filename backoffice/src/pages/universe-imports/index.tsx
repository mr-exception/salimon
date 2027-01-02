import { z } from 'zod'
import { importStateNames, importStates, moment, reason, UniversePlaces } from '@/entities/universe'
import { timeSchema } from '@/shared/api'
import { quantity } from '@/shared/lib/format'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, Time } from '@/shared/ui'

const whole = z.number().int()
const row = z.object({ id: z.string(), source: z.string(), status: z.enum(importStates), base: z.string().nullable(), rows: whole, expected: whole.nullable(), attempts: whole, lastFailure: z.string().nullable(), nextAttemptAt: timeSchema.nullable(), updatedAt: timeSchema.nullable(),
  result: z.object({ layer: z.string(), records: whole, kept: whole, proposals: whole, unplaced: whole, quarantined: whole }).nullable() })
const imports = defineList({
  path: 'universe/imports', name: 'imports', row,
  filters: [
    { kind: 'choice', name: 'status', label: 'Status', options: importStates.map(value => ({ value, label: importStateNames[value] })) },
    { kind: 'choice', name: 'source', label: 'Source', options: [{ value: 'gaia-dr3-stars-v1', label: 'Gaia DR3' }, { value: 'nasa-exoplanets-ps-v1', label: 'NASA Exoplanet Archive' }, { value: 'jpl-horizons-vectors-v1', label: 'JPL Horizons' }] },
  ],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="import" /> },
    { id: 'source', header: 'Source', cell: ({ source }) => source },
    { id: 'status', header: 'Status', cell: ({ status }) => importStateNames[status] },
    { id: 'rows', header: 'Rows read', cell: ({ rows, expected }) => quantity(rows, '') + (expected === null ? '' : ` of ${quantity(expected, '')}`) },
    { id: 'result', header: 'Result', cell: ({ result }) => result ? `${quantity(result.records, '')} records in ${result.layer}` : <Missing>None yet</Missing> },
    { id: 'aside', header: 'Set aside', cell: ({ result }) => result ? quantity(result.unplaced + result.quarantined + result.proposals, '') : <Missing>Not known yet</Missing> },
    { id: 'attempts', header: 'Failed tries', cell: ({ attempts }) => quantity(attempts, '') },
    { id: 'lastFailure', header: 'Last failure', cell: ({ lastFailure }) => reason(lastFailure) },
    { id: 'nextAttemptAt', header: 'Goes on', cell: ({ nextAttemptAt }) => nextAttemptAt ? <Time value={nextAttemptAt} /> : <Missing>No</Missing> },
    { id: 'updatedAt', header: 'Last change', cell: ({ updatedAt }) => moment(updatedAt, 'Unknown') },
  ],
})

export default function UniverseImportsPage() {
  return <Page title="Imports"><UniversePlaces here="/universe/imports" /><EntityList list={imports} /></Page>
}
