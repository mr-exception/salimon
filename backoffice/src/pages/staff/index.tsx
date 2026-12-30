import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import { z } from 'zod'
import { useSession } from '@/entities/session'
import { CommandButton } from '@/features/command'
import { timeSchema } from '@/shared/api'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, Time } from '@/shared/ui'

const roles = [{ value: 'viewer', label: 'Viewer' }, { value: 'operator', label: 'Operator' }, { value: 'super-admin', label: 'Super Admin' }] as const
const member = z.object({ id: z.string(), name: z.string(), role: z.string(), status: z.enum(['active', 'disabled']), createdAt: timeSchema, enrolled: z.boolean() })
const roleName = (role: string) => roles.find(({ value }) => value === role)?.label ?? role

function Commands({ id, name, role, status }: z.output<typeof member>) {
  const path = 'staff/' + encodeURIComponent(id), all = { permission: 'staff.manage' }
  if (useSession().name === name) return <Missing>This is you</Missing>
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      <CommandButton {...all} path={path + '/role'} label="Change role" title={`Change the role of ${name}?`} choice={{ name: 'role', label: 'New role', options: roles.filter(({ value }) => value !== role) }}>
        The member is signed out and has the new role at the next sign-in.
      </CommandButton>
      {status === 'active' ? <CommandButton {...all} path={path + '/disable'} label="Disable" danger title={`Disable ${name}?`}>The member is signed out at once and cannot sign in until somebody enables them again.</CommandButton>
        : <CommandButton {...all} path={path + '/enable'} label="Enable" title={`Enable ${name}?`}>The member can sign in again, with the same password, second factor and role.</CommandButton>}
    </Box>
  )
}

const staff = defineList({
  path: 'staff', name: 'staff', row: member, filters: [], sorts: [{ column: 'name', descending: false }],
  columns: [
    { id: 'name', header: 'Name', cell: ({ name }) => name },
    { id: 'role', header: 'Role', cell: ({ role }) => roleName(role) },
    { id: 'status', header: 'Status', cell: ({ status, enrolled }) => status === 'disabled' ? 'Disabled' : enrolled ? 'Active' : 'Not set up yet' },
    { id: 'command', header: 'Commands', cell: row => <Commands {...row} /> },
    { id: 'createdAt', header: 'Added', cell: ({ createdAt }) => <Time value={createdAt} /> },
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="member" /> },
  ],
})

export default function StaffPage() {
  return (
    <Page title="Staff">
      <Typography sx={{ mb: 2 }}>New members, and resets of a lost password or phone, are made where Core runs, with <code>node dist/admin/staff.js</code>.</Typography>
      <EntityList list={staff} />
    </Page>
  )
}
