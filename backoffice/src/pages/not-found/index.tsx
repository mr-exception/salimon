import Link from '@mui/material/Link'
import Typography from '@mui/material/Typography'
import { Link as RouterLink } from 'react-router'
import { Page } from '@/shared/ui'

export default function NotFoundPage() {
  return (
    <Page title="Page not found">
      <Typography>There is nothing at this address. <Link component={RouterLink} to="/">Go to the dashboard</Link></Typography>
    </Page>
  )
}
