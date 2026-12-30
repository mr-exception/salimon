import Button from '@mui/material/Button'
import Snackbar from '@mui/material/Snackbar'
import Typography from '@mui/material/Typography'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { endSession, useSession } from '@/entities/session'
import { ApiError, useApi } from '@/shared/api'

const roles: Record<string, string> = { viewer: 'Viewer', operator: 'Operator', 'super-admin': 'Super Admin' }

/** Who is signed in, and the way out. */
export function SignOut() {
  const api = useApi(), queries = useQueryClient(), { name, role, csrf } = useSession()
  const out = useMutation({
    mutationFn: () => api.post('auth/logout', { csrf, schema: z.undefined() }).catch((error: unknown) => {
      // Already over, which is what was asked for.
      if (!(error instanceof ApiError) || error.kind !== 'unauthenticated') throw error
    }),
    onSuccess: () => endSession(queries, 'none'),
  })
  return (
    <>
      <Typography variant="body2" color="textSecondary" noWrap sx={{ mr: 1, display: { xs: 'none', sm: 'block' } }}>{name} · {roles[role] ?? role}</Typography>
      <Button color="inherit" disabled={out.isPending} onClick={() => out.mutate()} sx={{ flexShrink: 0 }}>Sign out</Button>
      {/* The cookie is Core's, so only Core can end it. Nobody may walk away in the belief that it is gone. */}
      <Snackbar open={out.isError} onClose={(_, reason) => { if (reason !== 'clickaway') out.reset() }} message="You are still signed in. Core did not answer. Try again." />
    </>
  )
}
