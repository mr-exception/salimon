import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import { useMutation } from '@tanstack/react-query'
import { z } from 'zod'
import { useSession } from '@/entities/session'
import { useApi } from '@/shared/api'
import { Failure } from '@/shared/ui'

/** The masked address, and the whole one for those who may see it, after they ask. Core records it. It is gone when the page is left. */
export function Address({ accountId, masked }: { accountId: string; masked: string }) {
  const api = useApi(), { permissions } = useSession()
  const reveal = useMutation({ mutationFn: () => api.get(`accounts/${encodeURIComponent(accountId)}/address`, { schema: z.object({ address: z.string() }) }), gcTime: 0 })
  return (
    <>
      <Box component="span" sx={{ overflowWrap: 'anywhere' }}>{reveal.data?.address ?? masked}</Box>
      {permissions.includes('accounts.read-address') && (reveal.data
        ? <Button size="small" onClick={() => reveal.reset()} sx={{ ml: 1 }}>Hide</Button>
        : <Button size="small" onClick={() => reveal.mutate()} loading={reveal.isPending} sx={{ ml: 1 }}>Show the whole address</Button>)}
      {reveal.isError && <Failure error={reveal.error} />}
    </>
  )
}
