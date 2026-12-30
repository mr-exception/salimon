import { z } from 'zod'
import { CharacterStatus, deathCause, presenceName, presenceSchema } from '@/entities/character'
import { readingSchema } from '@/shared/api'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, ReadingValue } from '@/shared/ui'

const row = z.object({ id: z.string(), accountId: z.string(), username: z.string().nullable(), status: z.enum(['alive', 'dead']), shipId: z.string(), deathCause: z.string().nullable(), presence: readingSchema(presenceSchema) })
const characters = defineList({
  path: 'characters', name: 'characters', row,
  filters: [
    { kind: 'text', name: 'id', label: 'ID', help: 'The start of it, at least 3 characters', maxLength: 128, pattern: /^[\w:.-]{3,128}$/ },
    { kind: 'choice', name: 'status', label: 'Status', options: [{ value: 'alive', label: 'Alive' }, { value: 'dead', label: 'Dead' }] },
  ],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="character" to={'/characters/' + encodeURIComponent(id)} /> },
    { id: 'account', header: 'Account', cell: ({ username }) => username ?? <Missing>Removed</Missing> },
    { id: 'status', header: 'Status', cell: ({ status }) => <CharacterStatus status={status} /> },
    { id: 'presence', header: 'Presence', cell: ({ status, presence }) => status === 'dead' ? <Missing>None</Missing> : <ReadingValue reading={presence}>{presenceName}</ReadingValue> },
    { id: 'deathCause', header: 'Cause of death', cell: ({ status, deathCause: cause }) => cause ? deathCause(cause) : <Missing>{status === 'dead' ? 'Not recorded' : 'None'}</Missing> },
    { id: 'shipId', header: 'Ship', cell: ({ shipId }) => <Id value={shipId} name="ship" to={'/ships/' + encodeURIComponent(shipId)} /> },
  ],
})

export default function CharactersPage() {
  return <Page title="Characters"><EntityList list={characters} /></Page>
}
