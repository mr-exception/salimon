import { QueryObserver } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { z } from 'zod'
import { createApiClient } from './client'
import { ApiError } from './error'
import { createQueryClient, retryDelay, shouldRetry } from './query-client'

const schema = z.object({ name: z.string() })
const answer = (status: number, body: string, headers: Record<string, string> = {}) => new Response(body, { status, headers })
function core(respond: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn((url: URL, init: RequestInit) => Promise.resolve(respond(url, init)))
  vi.stubGlobal('fetch', fetch)
  return { api: createApiClient('https://core.example.test', 50), fetch }
}

test('returns the typed answer and drops fields that nobody declared', async () => {
  const { api, fetch } = core(() => answer(200, '{"name":"Ada","secret":"x"}'))
  expect(await api.get('things', { schema, query: { limit: 25, cursor: undefined, search: '' } })).toEqual({ name: 'Ada' })
  const [url, init] = fetch.mock.calls[0]!
  expect(String(url)).toBe('https://core.example.test/api/v1/admin/things?limit=25')
  expect(init).toMatchObject({ credentials: 'include', cache: 'no-store', redirect: 'error' })
  expect(JSON.stringify(init.headers)).not.toMatch(/authorization|token/i)
})

test.each([[400, 'invalid'], [401, 'unauthenticated'], [403, 'forbidden'], [404, 'not-found'], [429, 'limited'], [503, 'unavailable'], [500, 'unexpected'], [418, 'unexpected']])(
  'turns %i into %s without repeating what Core said', async (status, kind) => {
    const { api } = core(() => answer(status, '{"message":"E11000 mongodb://secret"}', { 'retry-after': '7', 'x-request-id': 'r-1' }))
    const error = await api.get('things', { schema }).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ kind, details: { status, requestId: 'r-1', retryAfterMs: 7000 } })
    expect(String(error)).not.toContain('mongodb')
  })

test.each(['not json', '{"name":1}', ''])('refuses the answer %j', async body => {
  await expect(core(() => answer(200, body)).api.get('things', { schema })).rejects.toMatchObject({ kind: 'unexpected' })
})

test('reports a Core that is gone or too slow', async () => {
  await expect(core(() => Promise.reject(TypeError('Failed to fetch'))).api.get('things', { schema })).rejects.toMatchObject({ kind: 'unreachable' })
  const hanging = core((_, init) => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason as Error))))
  await expect(hanging.api.get('things', { schema })).rejects.toMatchObject({ kind: 'unreachable' })
})

test('ends the request when nobody waits for it any more', async () => {
  let signal: AbortSignal | undefined
  const { api } = core((_, init) => { signal = init.signal!; return new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason as Error))) })
  const observer = new QueryObserver(createQueryClient(), { queryKey: ['things'], queryFn: ({ signal }) => api.get('things', { schema, signal }) })
  observer.subscribe(() => {})()
  await vi.waitFor(() => expect(signal?.aborted).toBe(true))
})

test('tries only temporary failures again, and waits as long as Core asks', () => {
  expect(shouldRetry(0, new ApiError('unavailable'))).toBe(true)
  expect(shouldRetry(2, new ApiError('unavailable'))).toBe(false)
  expect(shouldRetry(0, new ApiError('limited', { retryAfterMs: 60_000 }))).toBe(false)
  for (const kind of ['unauthenticated', 'forbidden', 'not-found', 'invalid', 'unexpected'] as const) expect(shouldRetry(0, new ApiError(kind))).toBe(false)
  expect(retryDelay(0, new ApiError('limited', { retryAfterMs: 5000 }))).toBe(5000)
  expect(retryDelay(1, new ApiError('unreachable'))).toBe(2000)
})

test('sends a change with the CSRF value and marks what the page asks by itself', async () => {
  const { api, fetch } = core((_, { method }) => method === 'POST' ? new Response(null, { status: 204 }) : answer(200, '{"name":"Ada"}'))
  expect(await api.post('things', { schema: z.undefined(), csrf: 'c', body: { a: 1 } })).toBeUndefined()
  await api.get('things', { schema, background: true })
  expect(fetch.mock.calls.map(([, { method, headers, body }]) => [method, headers, body])).toEqual([
    ['POST', { accept: 'application/json', 'content-type': 'application/json', 'x-csrf-token': 'c' }, '{"a":1}'],
    ['GET', { accept: 'application/json', 'x-background': '1' }, undefined],
  ])
})

test('tells the application when a read finds the session over', async () => {
  const over = vi.fn(), { api } = core(() => answer(401, ''))
  const queries = createQueryClient(over)
  await expect(queries.fetchQuery({ queryKey: ['things'], queryFn: () => api.get('things', { schema }) })).rejects.toMatchObject({ kind: 'unauthenticated' })
  expect(over).toHaveBeenCalledExactlyOnceWith(queries)
})
