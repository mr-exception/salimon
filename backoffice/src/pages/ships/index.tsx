import { z } from 'zod'
import { motionName, shipStatuses, ShipStatus } from '@/entities/ship'
import { readingSchema } from '@/shared/api'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, ReadingValue } from '@/shared/ui'

const row = z.object({ id: z.string(), characterId: z.string().nullable(), status: z.enum(shipStatuses), wreckId: z.string().nullable(), motion: readingSchema(z.string()).nullable() })
const ships = defineList({
  path: 'ships', name: 'ships', row,
  filters: [
    { kind: 'text', name: 'id', label: 'ID', help: 'The start of it, at least 3 characters', maxLength: 128, pattern: /^[\w:.-]{3,128}$/ },
    { kind: 'choice', name: 'status', label: 'Status', options: [{ value: 'active', label: 'Active' }, { value: 'lost', label: 'Lost' }] },
  ],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="ship" to={'/ships/' + encodeURIComponent(id)} /> },
    { id: 'status', header: 'Status', cell: ({ status }) => <ShipStatus status={status} /> },
    { id: 'motion', header: 'Motion', cell: ({ motion }) => motion ? <ReadingValue reading={motion}>{motionName}</ReadingValue> : <Missing>None</Missing> },
    { id: 'characterId', header: 'Character', cell: ({ characterId }) => characterId ? <Id value={characterId} name="character" to={'/characters/' + encodeURIComponent(characterId)} /> : <Missing>Not recorded</Missing> },
  ],
})

export default function ShipsPage() {
  return <Page title="Ships"><EntityList list={ships} /></Page>
}
