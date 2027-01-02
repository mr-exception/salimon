import { z } from 'zod'
import { outcomeNames, outcomes, reason, UniversePlaces } from '@/entities/universe'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page } from '@/shared/ui'

const row = z.object({ id: z.string(), job: z.string(), bodyId: z.string().nullable(), outcome: z.enum(outcomes), reason: z.string().nullable() })
const records = defineList({
  path: 'universe/quarantine', name: 'records set aside', row,
  filters: [
    { kind: 'choice', name: 'outcome', label: 'Outcome', options: outcomes.map(value => ({ value, label: outcomeNames[value] })) },
    { kind: 'text', name: 'job', label: 'Import', help: 'The whole ID of an import', maxLength: 128, pattern: /^[\w:.-]{1,128}$/ },
  ],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'bodyId', header: 'Body', cell: ({ bodyId }) => bodyId ? <Id value={bodyId} name="body" /> : <Missing>No ID</Missing> },
    { id: 'outcome', header: 'Outcome', cell: ({ outcome }) => outcomeNames[outcome] },
    { id: 'reason', header: 'Reason', cell: ({ reason: why }) => reason(why) },
    { id: 'job', header: 'Import', cell: ({ job }) => <Id value={job} name="import" to={'/universe/quarantine?job=' + encodeURIComponent(job)} /> },
  ],
})

export default function UniverseQuarantinePage() {
  return <Page title="Records set aside"><UniversePlaces here="/universe/quarantine" /><EntityList list={records} /></Page>
}
