import Box from '@mui/material/Box'
import { z } from 'zod'
import { containerName, loadSchema, LoadText } from '@/entities/inventory'
import { readingSchema } from '@/shared/api'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, ReadingValue } from '@/shared/ui'

const row = z.object({ id: z.string(), characterId: z.string().nullable(), shipId: z.string().nullable(), containers: z.array(z.object({ id: z.string(), kind: z.string(), load: readingSchema(loadSchema) })) })
const inventories = defineList({
  path: 'inventories', name: 'inventories', row,
  filters: [
    { kind: 'choice', name: 'owner', label: 'Held by', required: true, options: [{ value: 'character', label: 'Living characters' }, { value: 'ship', label: 'Ships' }] },
    { kind: 'text', name: 'id', label: 'ID of the holder', help: 'The start of it, at least 3 characters', maxLength: 128, pattern: /^[\w:.-]{3,128}$/ },
  ],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="inventory" to={'/inventories/' + encodeURIComponent(id)} /> },
    { id: 'containers', header: 'Load', cell: ({ containers }) => containers.length ? containers.map(({ id, kind, load }) => (
      <Box key={id} component="span" sx={{ display: 'block' }}>{containerName(kind)}: <ReadingValue reading={load}>{value => <LoadText load={value} />}</ReadingValue></Box>
    )) : <Missing>No container</Missing> },
    { id: 'characterId', header: 'Character', cell: ({ characterId }) => characterId ? <Id value={characterId} name="character" to={'/characters/' + encodeURIComponent(characterId)} /> : <Missing>Not recorded</Missing> },
    { id: 'shipId', header: 'Ship', cell: ({ shipId }) => shipId ? <Id value={shipId} name="ship" to={'/ships/' + encodeURIComponent(shipId)} /> : <Missing>None</Missing> },
  ],
})

export default function InventoriesPage() {
  return <Page title="Inventories"><EntityList list={inventories} /></Page>
}
