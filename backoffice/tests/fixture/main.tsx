import { createRoot } from 'react-dom/client'
import { createBrowserRouter, useParams } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { z } from 'zod'
import { Providers } from '@/app/providers'
import { createApiClient, createQueryClient, readingSchema, timeSchema } from '@/shared/api'
import { EntityDetail, Fields } from '@/shared/detail'
import { quantity } from '@/shared/lib/format'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, ReadingValue, Time } from '@/shared/ui'

const thing = z.object({ id: z.string(), name: z.string().nullable(), status: z.enum(['active', 'ended']), createdAt: timeSchema, mass: readingSchema(z.number()) })

const things = defineList({
  path: 'things', name: 'things', row: thing,
  filters: [
    { kind: 'text', name: 'search', label: 'Name', help: 'Start of the name' },
    { kind: 'choice', name: 'status', label: 'Status', options: [{ value: 'active', label: 'Active' }, { value: 'ended', label: 'Ended' }] },
  ],
  sorts: [{ column: 'createdAt', descending: true }, { column: 'createdAt', descending: false }, { column: 'name', descending: false }],
  columns: [
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="thing" to={'/things/' + encodeURIComponent(id)} /> },
    { id: 'name', header: 'Name', cell: ({ name }) => name ?? <Missing>None</Missing> },
    { id: 'status', header: 'Status', cell: ({ status }) => status },
    { id: 'createdAt', header: 'Created', cell: ({ createdAt }) => <Time value={createdAt} /> },
    { id: 'mass', header: 'Mass', cell: ({ mass }) => <ReadingValue reading={mass}>{grams => quantity(grams, 'g')}</ReadingValue> },
  ],
})

function ThingPage() {
  const id = useParams().id!
  return (
    <Page title="Thing">
      <EntityDetail path={'things/' + encodeURIComponent(id)} name="thing" schema={thing}>
        {({ id, name, mass, createdAt }) => <Fields title="Identity" fields={[
          ['ID', <Id value={id} name="thing" />], ['Name', name ?? <Missing>None</Missing>], ['Created', <Time value={createdAt} />],
          ['Mass', <ReadingValue reading={mass}>{grams => quantity(grams, 'g')}</ReadingValue>],
        ]} />}
      </EntityDetail>
    </Page>
  )
}

createRoot(document.getElementById('root')!).render(
  <Providers api={createApiClient('https://core.example.test')} queries={createQueryClient()}>
    <RouterProvider router={createBrowserRouter([
      { path: '/', element: <Page title="Things"><EntityList list={things} /></Page> }, { path: '/things/:id', element: <ThingPage /> },
    ])} />
  </Providers>,
)
