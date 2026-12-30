import Box from '@mui/material/Box'
import Link from '@mui/material/Link'
import Typography from '@mui/material/Typography'
import { useMemo } from 'react'
import { Link as RouterLink, useParams } from 'react-router'
import { z } from 'zod'
import { useSession } from '@/entities/session'
import { CommandButton } from '@/features/command'
import { timeSchema } from '@/shared/api'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, Time } from '@/shared/ui'

const session = z.object({ id: z.string(), createdAt: timeSchema, lastRefreshedAt: timeSchema.nullable(), expiresAt: timeSchema, revokedAt: timeSchema.nullable() })
type Session = z.output<typeof session>
const stateOf = ({ expiresAt, revokedAt }: Session) => revokedAt ? 'Revoked' : Date.parse(expiresAt) <= Date.now() ? 'Expired' : 'Open'
/** The column of commands is only there for those who may use it. */
const sessionsOf = (accountId: string, commands: boolean) => defineList({
  path: `accounts/${encodeURIComponent(accountId)}/sessions`, name: 'sessions', row: session, filters: [], sorts: [{ column: 'createdAt', descending: true }],
  columns: [
    { id: 'state', header: 'State', cell: stateOf },
    { id: 'createdAt', header: 'Created', cell: ({ createdAt }) => <Time value={createdAt} /> },
    { id: 'lastRefreshedAt', header: 'Last refresh', cell: ({ lastRefreshedAt }) => lastRefreshedAt ? <Time value={lastRefreshedAt} /> : <Missing>Never</Missing> },
    { id: 'expiresAt', header: 'Expires', cell: ({ expiresAt }) => <Time value={expiresAt} /> },
    { id: 'revokedAt', header: 'Revoked', cell: ({ revokedAt }) => revokedAt ? <Time value={revokedAt} /> : <Missing>No</Missing> },
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="session" /> },
    ...commands ? [{ id: 'command', header: 'Command', cell: (session: Session) => stateOf(session) === 'Open' ? <CommandButton permission="sessions.revoke" label="Revoke" danger title="Revoke this session?"
      path={`accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(session.id)}/revoke`}>The player is signed out on this device and leaves the game if this session plays. Signing in again stays possible.</CommandButton> : null }] : [],
  ],
})

export default function AccountSessionsPage() {
  const id = useParams().id!
  const commands = useSession().permissions.includes('sessions.revoke')
  const sessions = useMemo(() => sessionsOf(id, commands), [id, commands])
  return (
    <Page title="Sessions">
      <Typography sx={{ mb: 2 }}>Of account <Link component={RouterLink} to={'/accounts/' + encodeURIComponent(id)}>{id}</Link>. Core removes a session some time after it expires.</Typography>
      <Box sx={{ mb: 2 }}>
        <CommandButton permission="sessions.revoke" path={`accounts/${encodeURIComponent(id)}/sessions/revoke`} label="Revoke all sessions" danger title="Revoke all sessions?">
          The player is signed out everywhere and leaves the game at once. Signing in again stays possible.
        </CommandButton>
      </Box>
      <EntityList list={sessions} />
    </Page>
  )
}
