import { createContext, useContext, type ReactNode } from 'react'
import { ApiError } from '@/shared/api'
import { Failure, Page } from '@/shared/ui'
import type { Session } from './session'

const SessionContext = createContext<Session | null>(null)
export const SessionProvider = SessionContext

/** The member who is signed in. Only what the session gate has let through can ask. */
export function useSession() {
  const session = useContext(SessionContext)
  if (!session) throw Error('There is no session here')
  return session
}

/** Does not even begin a page that the member may not read. Core refuses its requests in any case. */
export function Allowed({ permission, title, children }: { permission: string; title: string; children: ReactNode }) {
  return useSession().permissions.includes(permission) ? children : <Page title={title}><Failure error={new ApiError('forbidden')} /></Page>
}
