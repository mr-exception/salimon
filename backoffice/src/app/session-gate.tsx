import Box from '@mui/material/Box'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { SessionProvider, sessionQuery } from '@/entities/session'
import { SignIn } from '@/features/sign-in'
import { useApi } from '@/shared/api'
import { Failure, Loading } from '@/shared/ui'

/** Shows nothing of the site before Core has confirmed the session. The address stays, so the right page opens after the sign-in. */
export function SessionGate({ children }: { children: ReactNode }) {
  const session = useQuery(sessionQuery(useApi(), useQueryClient()))
  if (session.data === 'none' || session.data === 'ended') return <SignIn ended={session.data === 'ended'} />
  // A later check that fails for a moment does not take the page away. The page says itself what it cannot read.
  if (session.data) return <SessionProvider key={session.data.csrf} value={session.data}>{children}</SessionProvider>
  return (
    <Box component="main" sx={{ maxWidth: 480, mx: 'auto', p: 3 }}>
      {session.isError ? <Failure error={session.error} onRetry={() => void session.refetch()} /> : <Loading label="Checking your session" />}
    </Box>
  )
}
