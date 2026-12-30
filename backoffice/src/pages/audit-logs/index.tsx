import Chip from '@mui/material/Chip'
import Link from '@mui/material/Link'
import Typography from '@mui/material/Typography'
import { Link as RouterLink } from 'react-router'
import { z } from 'zod'
import { timeSchema } from '@/shared/api'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, Time } from '@/shared/ui'

const outcomes = { succeeded: ['Succeeded', 'success'], denied: ['Refused', 'error'], failed: ['Nothing changed or found', 'warning'] } as const
/** The words that Core writes. A refusal for a missing permission has the name of the permission. */
const actions: Record<string, string> = {
  'accounts.suspend': 'Suspend an account', 'accounts.reactivate': 'Reactivate an account', 'sessions.revoke': 'Revoke a session', 'sessions.revoke-all': 'Revoke all sessions',
  'staff.role.viewer': 'Make a member Viewer', 'staff.role.operator': 'Make a member Operator', 'staff.role.super-admin': 'Make a member Super Admin', 'staff.disable': 'Disable a member', 'staff.enable': 'Enable a member',
  'staff.add': 'Add a member', 'staff.reset': 'Reset the access of a member', 'accounts.read': 'Open an account', 'accounts.read-address': 'Show a whole address', 'accounts.find-by-address': 'Search by address',
  'sessions.read': 'List the sessions of an account', 'auth.password': 'Sign-in, password', 'auth.mfa': 'Sign-in, code of the app', 'auth.recovery-code': 'Sign-in, recovery code', 'auth.prove': 'New code for commands',
  'auth.enroll': 'First setup', 'auth.sign-out': 'Sign out',
}
const event = z.object({ id: z.string(), at: timeSchema, action: z.string(), outcome: z.enum(['succeeded', 'denied', 'failed']), staff: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  target: z.object({ kind: z.string(), id: z.string(), name: z.string().nullable() }).nullable(), reason: z.string().nullable(), requestId: z.string().nullable() })

const log = defineList({
  path: 'audit-logs', name: 'events', row: event,
  filters: [
    { kind: 'choice', name: 'outcome', label: 'Outcome', options: Object.entries(outcomes).map(([value, [label]]) => ({ value, label })) },
    { kind: 'choice', name: 'action', label: 'Action', options: Object.entries(actions).map(([value, label]) => ({ value, label })) },
    { kind: 'text', name: 'staff', label: 'Staff name', help: 'The whole name', maxLength: 32, pattern: /^[\w.-]{3,32}$/ },
    { kind: 'text', name: 'target', label: 'Record', help: 'The whole ID of what it was about', maxLength: 256, pattern: /^[\w:.-]{1,256}$/ },
  ],
  sorts: [{ column: 'at', descending: true }, { column: 'at', descending: false }],
  columns: [
    { id: 'at', header: 'Time', cell: ({ at }) => <Time value={at} /> },
    { id: 'staff', header: 'Who', cell: ({ staff, action }) => staff ? staff.name ?? <Id value={staff.id} name="member" /> : <Missing>{action.startsWith('staff.') ? 'Command in the container' : 'Not known'}</Missing> },
    { id: 'action', header: 'Action', cell: ({ action }) => actions[action] ?? action },
    { id: 'outcome', header: 'Outcome', cell: ({ outcome }) => <Chip component="span" size="small" variant="outlined" label={outcomes[outcome][0]} color={outcomes[outcome][1]} /> },
    { id: 'reason', header: 'Reason', cell: ({ reason }) => reason ?? <Missing>None</Missing> },
    { id: 'target', header: 'Record', cell: ({ target }) => !target ? <Missing>None</Missing> : target.name ?? (target.kind === 'account'
      ? <Link component={RouterLink} to={'/accounts/' + encodeURIComponent(target.id)}>Account {target.id}</Link> : <Id value={target.id} name={target.kind} />) },
    { id: 'requestId', header: 'Request', cell: ({ requestId }) => requestId ? <Id value={requestId} name="request" /> : <Missing>None</Missing> },
  ],
})

export default function AuditPage() {
  return (
    <Page title="Audit log">
      <Typography sx={{ mb: 2 }}>What staff did, for 365 days. Nobody can change it here.</Typography>
      <EntityList list={log} />
    </Page>
  )
}
