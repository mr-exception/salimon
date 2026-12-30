import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { ApiError, timeSchema, type ApiClient } from '@/shared/api'

const sessionSchema = z.object({
  name: z.string(), role: z.string(),
  // A newer Core may know a permission that this site does not.
  permissions: z.array(z.string()), recoveryCodesLeft: z.number(), endsAt: timeSchema, csrf: z.string(),
})
export type Session = z.output<typeof sessionSchema>
/** `none`: nobody is signed in. `ended`: somebody was, until Core said otherwise. */
export type SessionState = Session | 'none' | 'ended'

export const sessionKey = ['session'] as const
const checkEveryMs = 60_000
const live = (state: SessionState | undefined): state is Session => typeof state === 'object'

/** Forgets everything that Core said to an earlier session. */
function forget(queries: QueryClient) {
  queries.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== sessionKey[0] })
}

/** Takes everything protected off the page. */
export function endSession(queries: QueryClient, state: 'none' | 'ended' = 'ended') {
  void queries.cancelQueries({ queryKey: sessionKey }, { revert: false })
  if (live(queries.getQueryData<SessionState>(sessionKey)) || state === 'none') queries.setQueryData<SessionState>(sessionKey, state)
  forget(queries)
}

/** Core has just opened a session. Only its own answer about it lets anybody in. Tells whether it did. */
export async function startSession(queries: QueryClient) {
  await queries.refetchQueries({ queryKey: sessionKey }, { throwOnError: true })
  return live(queries.getQueryData<SessionState>(sessionKey))
}

/** Asks Core whose session the cookie is. A session that is over, in this window or by another one, is noticed within a minute. */
export function sessionQuery(api: ApiClient, queries: QueryClient) {
  return queryOptions<SessionState>({
    queryKey: sessionKey,
    queryFn: async ({ signal }) => {
      const before = queries.getQueryData<SessionState>(sessionKey)
      try {
        const session = await api.get('auth/me', { schema: sessionSchema, signal, background: live(before) })
        // Another window may have signed in somebody else.
        if (live(before) && before.csrf !== session.csrf) forget(queries)
        return session
      } catch (error) {
        if (!(error instanceof ApiError) || error.kind !== 'unauthenticated') throw error
        forget(queries)
        return live(before) ? 'ended' : before ?? 'none'
      }
    },
    gcTime: Infinity, staleTime: 0,
    // Not while somebody signs in: the recovery codes are shown when the session already exists, and must stay on the page.
    refetchInterval: ({ state }) => live(state.data) && checkEveryMs,
    refetchOnWindowFocus: ({ state }) => live(state.data) && 'always',
    refetchOnReconnect: ({ state }) => live(state.data) && 'always',
  })
}
