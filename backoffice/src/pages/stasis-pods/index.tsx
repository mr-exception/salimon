import { z } from 'zod'
import { PodStatus, podStatuses, podStatusNames } from '@/entities/stasis-pod'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page } from '@/shared/ui'

const row = z.object({ id: z.string(), shipId: z.string(), status: z.enum(podStatuses), characterId: z.string().nullable() })
const pods = defineList({
  path: 'stasis-pods', name: 'pods', row,
  filters: [
    { kind: 'text', name: 'id', label: 'ID', help: 'The start of it, at least 3 characters', maxLength: 128, pattern: /^[\w:.-]{3,128}$/ },
    { kind: 'choice', name: 'status', label: 'Status', options: podStatuses.map(value => ({ value, label: podStatusNames[value] })) },
  ],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="pod" to={'/stasis-pods/' + encodeURIComponent(id)} /> },
    { id: 'status', header: 'Status', cell: ({ status }) => <PodStatus status={status} /> },
    { id: 'characterId', header: 'Assigned to', cell: ({ characterId }) => characterId ? <Id value={characterId} name="character" to={'/characters/' + encodeURIComponent(characterId)} /> : <Missing>Nobody</Missing> },
    { id: 'shipId', header: 'Ship', cell: ({ shipId }) => <Id value={shipId} name="ship" to={'/ships/' + encodeURIComponent(shipId)} /> },
  ],
})

export default function StasisPodsPage() {
  return <Page title="Stasis Pods"><EntityList list={pods} /></Page>
}
