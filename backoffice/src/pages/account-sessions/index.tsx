import Link from '@mui/material/Link'
import Typography from '@mui/material/Typography'
import { useMemo } from 'react'
import { Link as RouterLink, useParams } from 'react-router'
import { z } from 'zod'
import { timeSchema } from '@/shared/api'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, Time } from '@/shared/ui'

const session = z.object({ id: z.string(), createdAt: timeSchema, lastRefreshedAt: timeSchema.nullable(), expiresAt: timeSchema, revokedAt: timeSchema.nullable() })
const sessionsOf = (accountId: string) => defineList({
  path: `accounts/${encodeURIComponent(accountId)}/sessions`, name: 'sessions', row: session, filters: [], sorts: [{ column: 'createdAt', descending: true }],
  columns: [
    { id: 'state', header: 'State', cell: ({ expiresAt, revokedAt }) => revokedAt ? 'Revoked' : Date.parse(expiresAt) <= Date.now() ? 'Expired' : 'Open' },
    { id: 'createdAt', header: 'Created', cell: ({ createdAt }) => <Time value={createdAt} /> },
    { id: 'lastRefreshedAt', header: 'Last refresh', cell: ({ lastRefreshedAt }) => lastRefreshedAt ? <Time value={lastRefreshedAt} /> : <Missing>Never</Missing> },
    { id: 'expiresAt', header: 'Expires', cell: ({ expiresAt }) => <Time value={expiresAt} /> },
    { id: 'revokedAt', header: 'Revoked', cell: ({ revokedAt }) => revokedAt ? <Time value={revokedAt} /> : <Missing>No</Missing> },
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="session" /> },
  ],
})

export default function AccountSessionsPage() {
  const id = useParams().id!
  const sessions = useMemo(() => sessionsOf(id), [id])
  return (
    <Page title="Sessions">
      <Typography sx={{ mb: 2 }}>Of account <Link component={RouterLink} to={'/accounts/' + encodeURIComponent(id)}>{id}</Link>. Core removes a session some time after it expires.</Typography>
      <EntityList list={sessions} />
    </Page>
  )
}
