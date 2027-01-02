import Typography from '@mui/material/Typography'
import { z } from 'zod'
import { bases, basisNames, kindNames, kinds, UniversePlaces } from '@/entities/universe'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page } from '@/shared/ui'

const row = z.object({ id: z.string(), kind: z.enum(kinds), systemId: z.string(), parentId: z.string().nullable(), layer: z.string(), basis: z.enum(bases), name: z.string().nullable() })
const bodies = defineList({
  path: 'universe/bodies', name: 'bodies', row,
  filters: [
    { kind: 'text', name: 'id', label: 'ID', help: 'The start of it, at least 3 characters', maxLength: 128, pattern: /^[\w:.-]{3,128}$/ },
    { kind: 'choice', name: 'kind', label: 'Kind', options: kinds.map(value => ({ value, label: kindNames[value] })) },
    { kind: 'text', name: 'system', label: 'System', help: 'The whole ID of a system', maxLength: 128, pattern: /^[\w:.-]{1,128}$/ },
  ],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="body" to={'/universe/bodies/' + encodeURIComponent(id)} /> },
    { id: 'name', header: 'Name', cell: ({ name }) => name ?? <Missing>None</Missing> },
    { id: 'kind', header: 'Kind', cell: ({ kind }) => kindNames[kind] },
    { id: 'basis', header: 'Known by', cell: ({ basis }) => basisNames[basis] },
    { id: 'systemId', header: 'System', cell: ({ systemId }) => <Id value={systemId} name="system" to={'/universe/bodies?system=' + encodeURIComponent(systemId)} /> },
    { id: 'layer', header: 'Layer', cell: ({ layer }) => layer },
  ],
})

export default function UniverseBodiesPage() {
  return (
    <Page title="Bodies of the universe">
      <UniversePlaces here="/universe/bodies" />
      <Typography variant="body2" sx={{ mb: 2 }}>Only bodies that were written down in the active release. What the recipe describes cannot be listed.</Typography>
      <EntityList list={bodies} />
    </Page>
  )
}
