import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Typography from '@mui/material/Typography'
import { ApiError } from '../api'

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 4 }}>
      <CircularProgress size={24} aria-hidden />
      <Typography>{label}…</Typography>
    </Box>
  )
}

/** Shows only fixed texts. The request ID finds the matching line in Core's log. */
export function Failure({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const known = error instanceof ApiError ? error : undefined
  return (
    <Alert severity={known?.kind === 'forbidden' || known?.kind === 'not-found' ? 'warning' : 'error'}
      action={onRetry && known?.kind !== 'forbidden' ? <Button color="inherit" size="small" onClick={onRetry}>Try again</Button> : undefined}>
      {known?.message ?? 'Something went wrong on this page.'}
      {known?.details.requestId && <Typography variant="body2">Request {known.details.requestId}</Typography>}
    </Alert>
  )
}
