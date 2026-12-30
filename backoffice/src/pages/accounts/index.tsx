import Link from '@mui/material/Link'
import { Link as RouterLink } from 'react-router'
import { AccountStatus, accountSchema, providerName } from '@/entities/account'
import { FindByAddress } from '@/features/find-by-address'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page, Time } from '@/shared/ui'

const accounts = defineList({
  path: 'accounts', name: 'accounts', row: accountSchema,
  filters: [
    { kind: 'text', name: 'search', label: 'Username', help: 'The start of it, at least 3 letters', maxLength: 24, pattern: /^\w{3,24}$/, sortedBy: 'username' },
    { kind: 'choice', name: 'status', label: 'Status', options: [{ value: 'active', label: 'Active' }, { value: 'unverified', label: 'Never verified' },
      { value: 'suspended', label: 'Suspended' }, { value: 'deleted', label: 'Deleted' }] },
  ],
  sorts: [{ column: 'createdAt', descending: true }, { column: 'createdAt', descending: false }],
  columns: [
    { id: 'username', header: 'Username', cell: ({ id, username }) => <Link component={RouterLink} to={'/accounts/' + encodeURIComponent(id)}>{username}</Link> },
    { id: 'status', header: 'Status', cell: account => <AccountStatus account={account} /> },
    { id: 'address', header: 'Mail address', cell: ({ address }) => address },
    { id: 'providers', header: 'Linked sign-in', cell: ({ providers }) => providers.map(providerName).join(', ') || <Missing>None</Missing> },
    { id: 'createdAt', header: 'Created', cell: ({ createdAt }) => <Time value={createdAt} /> },
    { id: 'id', header: 'ID', cell: ({ id }) => <Id value={id} name="account" to={'/accounts/' + encodeURIComponent(id)} /> },
  ],
})

export default function AccountsPage() {
  return <Page title="Accounts"><FindByAddress /><EntityList list={accounts} /></Page>
}
