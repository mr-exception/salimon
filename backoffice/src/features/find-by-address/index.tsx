import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import TextField from '@mui/material/TextField'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { z } from 'zod'
import { useSession } from '@/entities/session'
import { useApi } from '@/shared/api'
import { Failure } from '@/shared/ui'

/** Opens the account of one whole address. The address never gets into the address bar, and Core records each search. */
export function FindByAddress() {
  const api = useApi(), navigate = useNavigate(), { csrf, permissions } = useSession()
  const [address, setAddress] = useState('')
  const search = useMutation({
    mutationFn: () => api.post('accounts/find-by-address', { csrf, body: { address }, schema: z.object({ id: z.string().nullable() }) }),
    onSuccess: ({ id }) => { if (id) void navigate('/accounts/' + encodeURIComponent(id)) },
  })
  if (!permissions.includes('accounts.read-address')) return null
  return (
    <Box component="form" noValidate role="search" aria-label="Find by mail address" sx={{ mb: 3 }} onSubmit={event => { event.preventDefault(); search.mutate() }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'flex-start' }}>
        <TextField size="small" type="email" label="Mail address" helperText="The whole address. Each search is recorded." value={address} autoComplete="off"
          onChange={event => { setAddress(event.target.value); search.reset() }} slotProps={{ htmlInput: { maxLength: 254 } }} />
        <Button type="submit" variant="outlined" disabled={!/^\S+@\S+\.\S+$/.test(address.trim())} loading={search.isPending} sx={{ height: 40 }}>Find</Button>
      </Box>
      <Box role="status">{search.data?.id === null && <Alert severity="info" sx={{ mt: 1 }}>No account has this address.</Alert>}</Box>
      {search.isError && <Failure error={search.error} />}
    </Box>
  )
}
