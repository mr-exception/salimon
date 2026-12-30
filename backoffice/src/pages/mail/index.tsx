import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import { z } from 'zod'
import { timeSchema } from '@/shared/api'
import { EntityDetail, Fields } from '@/shared/detail'
import { quantity } from '@/shared/lib/format'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, Time } from '@/shared/ui'

const statuses = ['pending', 'sent', 'failed'] as const
const statusNames = { pending: 'Waiting', sent: 'Sent', failed: 'Failed' } as const, colors = { pending: 'warning', sent: 'success', failed: 'error' } as const
const summary = z.object({ observedAt: timeSchema, countLimit: z.number(), counts: z.object({ pending: z.number(), sent: z.number(), failed: z.number() }), more: z.array(z.enum(statuses)), oldestPendingAt: timeSchema.nullable() })

const outcomes: Record<string, string> = {
  accepted: 'The provider took it', retry: 'Tries again', suppressed: 'The address is blocked after a bounce or complaint', stale: 'Was not needed any more', unreadable: 'Core could not read it',
  rejected: 'The provider refused it', exhausted: 'Too many attempts', expired: 'Expired', expired_or_exhausted: 'Expired or too many attempts', other: 'Another outcome',
}
const kinds: Record<string, string> = {
  verification: 'Verify the address', reset: 'Reset the password', reactivation: 'Bring the account back', 'email-change': 'Confirm a new address', 'email-reclaim': 'Free the address', 'password-updated': 'Password changed',
  'email-changed': 'Address changed', 'account-deleted': 'Account deleted', 'account-reactivated': 'Account is back',
  'suspicious-login': 'Unusual sign-in', 'provider-linked': 'Sign-in provider linked', 'provider-unlinked': 'Sign-in provider removed',
}
const row = z.object({ id: z.string(), kind: z.string(), status: z.enum(statuses), attempts: z.number(), createdAt: timeSchema, nextAttemptAt: timeSchema.nullable(), outcome: z.string().nullable() })
const mail = defineList({
  path: 'mail', name: 'mails', row,
  filters: [{ kind: 'choice', name: 'status', label: 'Status', options: statuses.map(value => ({ value, label: statusNames[value] })) }],
  sorts: [{ column: 'createdAt', descending: true }, { column: 'createdAt', descending: false }],
  columns: [
    { id: 'kind', header: 'About', cell: ({ kind }) => kinds[kind] ?? kind },
    { id: 'status', header: 'Status', cell: ({ status }) => <Chip component="span" size="small" variant="outlined" label={statusNames[status]} color={colors[status]} /> },
    { id: 'outcome', header: 'Outcome', cell: ({ outcome }) => outcome ? outcomes[outcome] ?? outcome : <Missing>None yet</Missing> },
    { id: 'attempts', header: 'Attempts', cell: ({ attempts }) => attempts },
    { id: 'createdAt', header: 'Created', cell: ({ createdAt }) => <Time value={createdAt} /> },
    { id: 'nextAttemptAt', header: 'Next attempt', cell: ({ nextAttemptAt }) => nextAttemptAt ? <Time value={nextAttemptAt} /> : <Missing>None</Missing> },
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="mail" /> },
  ],
})

export default function MailPage() {
  return (
    <Page title="Mail">
      <Box sx={{ mb: 3 }}>
        <EntityDetail path="mail/summary" name="queue" schema={summary} everyMs={60_000}>
          {({ countLimit, counts, more, oldestPendingAt }) => <Fields title="Queue" fields={[
            ...statuses.map(status => [statusNames[status], more.includes(status) ? `More than ${quantity(countLimit, '')}` : quantity(counts[status], '')] as const),
            ['Oldest waiting mail', oldestPendingAt ? <Time value={oldestPendingAt} /> : <Missing>None</Missing>],
          ]} />}
        </EntityDetail>
      </Box>
      <EntityList list={mail} />
    </Page>
  )
}
