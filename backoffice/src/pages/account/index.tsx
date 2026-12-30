import Box from '@mui/material/Box'
import Link from '@mui/material/Link'
import Typography from '@mui/material/Typography'
import { useMemo } from 'react'
import { Link as RouterLink, useParams } from 'react-router'
import { z } from 'zod'
import { AccountStatus, accountSchema, providerName } from '@/entities/account'
import { CharacterStatus, deathCause } from '@/entities/character'
import { useSession } from '@/entities/session'
import { CommandButton } from '@/features/command'
import { Address } from '@/features/reveal-address'
import { EntityDetail, Fields } from '@/shared/detail'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, Time } from '@/shared/ui'

const run = z.object({ id: z.string(), status: z.enum(['alive', 'dead']), shipId: z.string(), deathCause: z.string().nullable() })
const runsOf = (path: string) => defineList({
  path: path + '/characters', name: 'characters', row: run, filters: [], sorts: [{ column: 'status', descending: false }],
  columns: [
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="character" to={'/characters/' + encodeURIComponent(id)} /> },
    { id: 'status', header: 'Status', cell: ({ status }) => <CharacterStatus status={status} /> },
    { id: 'deathCause', header: 'Cause of death', cell: ({ status, deathCause: cause }) => cause ? deathCause(cause) : <Missing>{status === 'dead' ? 'Not recorded' : 'None'}</Missing> },
    { id: 'shipId', header: 'Ship', cell: ({ shipId }) => <Id value={shipId} name="ship" to={'/ships/' + encodeURIComponent(shipId)} /> },
  ],
})

export default function AccountPage() {
  const id = useParams().id!, path = 'accounts/' + encodeURIComponent(id)
  const { permissions } = useSession()
  const runs = useMemo(() => runsOf(path), [path])
  return (
    <Page title="Account">
      <EntityDetail key={id} path={path} name="account" schema={accountSchema}>
        {account => <>
          <Fields title={account.username} fields={[
            ['ID', <Id value={account.id} name="account" />], ['Status', <AccountStatus account={account} />], ['Created', <Time value={account.createdAt} />],
            ['Mail address', <Address accountId={account.id} masked={account.address} />],
            ['Address verified', account.emailVerifiedAt ? <Time value={account.emailVerifiedAt} /> : <Missing>Never</Missing>],
            ...account.verificationDeadline ? [['Must be verified before', <Time value={account.verificationDeadline} />] as const] : [],
            ...account.deletionDeadline ? [['Removed after', <Time value={account.deletionDeadline} />] as const] : [],
            ['Linked sign-in', account.providers.map(providerName).join(', ') || <Missing>None</Missing>],
          ]} />
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {account.status === 'active' && <CommandButton permission="accounts.suspend" path={path + '/suspend'} label="Suspend" danger title={`Suspend ${account.username}?`}>
              The player is signed out everywhere, leaves the game at once and cannot come back until the account is reactivated. Characters and possessions stay. The player gets no mail about it.
            </CommandButton>}
            {account.status === 'suspended' && <CommandButton permission="accounts.reactivate" path={path + '/reactivate'} label="Reactivate" title={`Reactivate ${account.username}?`}>
              The player can sign in and play again. The old sessions stay revoked. An account that was never verified in time cannot come back.
            </CommandButton>}
          </Box>
          {permissions.includes('sessions.read') && <Link component={RouterLink} to="sessions">Sessions of this account</Link>}
          {permissions.includes('audit.read') && <Link component={RouterLink} to={'/audit-logs?target=' + encodeURIComponent(id)}>What staff did with this account</Link>}
          {permissions.includes('characters.read') && <Box component="section" aria-labelledby="characters">
            <Typography id="characters" variant="h2" sx={{ mb: 2 }}>Characters</Typography>
            <EntityList list={runs} />
          </Box>}
        </>}
      </EntityDetail>
    </Page>
  )
}
