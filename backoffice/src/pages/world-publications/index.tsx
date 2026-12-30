import { z } from 'zod'
import { defineList, EntityList } from '@/shared/list'
import { Id, Page } from '@/shared/ui'

const row = z.object({ id: z.string(), revision: z.string(), kind: z.enum(['world', 'motion', 'environment', 'station']), digest: z.string(), status: z.enum(['current', 'superseded']) })
const kinds = { world: 'World', motion: 'Motion', environment: 'Environment', station: 'Station' } as const, statuses = { current: 'Current', superseded: 'Replaced' } as const
const publications = defineList({
  path: 'world-publications', name: 'publications', row,
  filters: [{ kind: 'choice', name: 'status', label: 'Status', options: [{ value: 'current', label: 'Current' }, { value: 'superseded', label: 'Replaced' }] }],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'Revision', cell: ({ revision }) => revision },
    { id: 'kind', header: 'Content', cell: ({ kind }) => kinds[kind] },
    { id: 'status', header: 'Status', cell: ({ status }) => statuses[status] },
    { id: 'digest', header: 'SHA-256', cell: ({ digest }) => <Id value={digest} name="digest" /> },
  ],
})

export default function WorldPublicationsPage() {
  return <Page title="World publications"><EntityList list={publications} /></Page>
}
