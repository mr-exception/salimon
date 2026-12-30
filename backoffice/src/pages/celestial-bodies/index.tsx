import Link from '@mui/material/Link'
import { Link as RouterLink } from 'react-router'
import { z } from 'zod'
import { bodyTypeNames, bodyTypes } from '@/entities/celestial-body'
import { exact } from '@/shared/lib/format'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page } from '@/shared/ui'

const row = z.object({ id: z.string(), type: z.enum(bodyTypes), parentId: z.string().nullable(), revision: z.string(), massKg: z.number().nullable(), radiusM: z.number().nullable() })
const address = (id: string) => '/celestial-bodies/' + encodeURIComponent(id)
const bodies = defineList({
  path: 'celestial-bodies', name: 'celestial bodies', row,
  filters: [
    { kind: 'text', name: 'id', label: 'ID', help: 'The start of it, at least 3 characters', maxLength: 128, pattern: /^[\w:.-]{3,128}$/ },
    { kind: 'choice', name: 'type', label: 'Type', options: bodyTypes.map(value => ({ value, label: bodyTypeNames[value] })) },
    { kind: 'text', name: 'parent', label: 'Moves around', help: 'The whole ID of a body', maxLength: 128, pattern: /^[\w:.-]{1,128}$/ },
  ],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="body" to={address(id)} /> },
    { id: 'type', header: 'Type', cell: ({ type }) => bodyTypeNames[type] },
    { id: 'parentId', header: 'Moves around', cell: ({ parentId }) => parentId ? <Id value={parentId} name="body" to={address(parentId)} /> : <Missing>Nothing published</Missing> },
    { id: 'massKg', header: 'Mass', cell: ({ massKg }) => massKg === null ? <Missing>Not published</Missing> : exact(massKg, 'kg') },
    { id: 'radiusM', header: 'Radius', cell: ({ radiusM }) => radiusM === null ? <Missing>Not published</Missing> : exact(radiusM, 'm') },
    { id: 'revision', header: 'Publication', cell: ({ revision }) => revision },
  ],
})

export default function CelestialBodiesPage() {
  return (
    <Page title="Celestial bodies">
      <Link component={RouterLink} to="/world-publications" sx={{ display: 'inline-block', mb: 2 }}>World publications</Link>
      <EntityList list={bodies} />
    </Page>
  )
}
