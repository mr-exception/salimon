import { QueryCache, QueryClient } from '@tanstack/react-query'
import { ApiError } from './error'

const attempts = 2
const longestWaitMs = 30_000

/** Only a temporary failure is tried again, at most twice. A refusal or a missing record stays what it is. */
export function shouldRetry(failures: number, error: Error) {
  return failures < attempts && error instanceof ApiError && error.temporary && (error.details.retryAfterMs ?? 0) <= longestWaitMs
}

/** Waits as long as Core asks for, and never less than the usual step. */
export function retryDelay(failures: number, error: Error) {
  const step = Math.min(1000 * 2 ** failures, longestWaitMs)
  return error instanceof ApiError ? Math.max(step, error.details.retryAfterMs ?? 0) : step
}

/** `onSignedOut` hears of every read that Core refused because the session is over. */
export function createQueryClient(onSignedOut?: (queries: QueryClient) => void) {
  const queries: QueryClient = new QueryClient({ queryCache: new QueryCache({ onError: error => {
    if (error instanceof ApiError && error.kind === 'unauthenticated') onSignedOut?.(queries)
  } }), defaultOptions: {
    queries: { retry: shouldRetry, retryDelay, staleTime: 10_000, refetchOnWindowFocus: false },
    mutations: { retry: false },
  } })
  return queries
}
