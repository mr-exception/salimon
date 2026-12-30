import type { z } from 'zod'
import { ApiError, kindOfStatus } from './error'

export type QueryValues = Readonly<Record<string, string | number | boolean | undefined>>

export interface RequestOptions<Schema extends z.ZodType> {
  /** What the answer must look like. Anything else is an error, never a half-filled page. */
  readonly schema: Schema
  readonly query?: QueryValues
  /** TanStack Query passes this and ends it when nobody waits for the answer any more. */
  readonly signal?: AbortSignal
}

const timeoutMs = 15_000

/** Core sends seconds. A date is allowed by HTTP, but Core never sends one. */
function retryAfterMs(response: Response) {
  const text = response.headers.get('retry-after')
  return text && /^\d{1,5}$/.test(text) ? Number(text) * 1000 : undefined
}

/** Core's admin API. The session is a cookie that only the browser sees, so no token of it passes through here. */
export function createApiClient(origin: string, timeout = timeoutMs) {
  async function send<Schema extends z.ZodType>(method: 'GET' | 'POST', path: string, { schema, query = {}, signal }: RequestOptions<Schema>,
    headers: Record<string, string>, content?: string): Promise<z.output<Schema>> {
    const url = new URL('/api/v1/admin/' + path, origin)
    for (const [name, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(name, String(value))
    const late = AbortSignal.timeout(timeout)
    let response: Response
    let body: unknown
    try {
      response = await fetch(url, { method, body: content, credentials: 'include', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { accept: 'application/json', ...headers }, signal: signal ? AbortSignal.any([signal, late]) : late })
      const text = await response.text()
      try { body = JSON.parse(text) } catch { body = undefined }
    } catch (error) {
      // The caller gave up. That is not a failure, and TanStack Query must see its own signal's reason.
      if (signal?.aborted) throw error
      throw new ApiError('unreachable')
    }
    const details = { status: response.status, requestId: response.headers.get('x-request-id') ?? undefined, retryAfterMs: retryAfterMs(response) }
    if (!response.ok) throw new ApiError(kindOfStatus(response.status), details)
    const parsed = schema.safeParse(body)
    if (!parsed.success) throw new ApiError('unexpected', details)
    return parsed.data
  }
  return {
    /** `background` marks a request that the page makes by itself, so that it does not make the session last longer. */
    get<Schema extends z.ZodType>(path: string, { background, ...options }: RequestOptions<Schema> & { readonly background?: boolean }) {
      return send('GET', path, options, background ? { 'x-background': '1' } : {})
    },
    /** `csrf` is the value that the last answer about the session brought. Only the start of a session has none. */
    post<Schema extends z.ZodType>(path: string, { csrf, body, ...options }: RequestOptions<Schema> & { readonly csrf?: string; readonly body?: object }) {
      return send('POST', path, options, { ...(body && { 'content-type': 'application/json' }), ...(csrf && { 'x-csrf-token': csrf }) }, body && JSON.stringify(body))
    },
  }
}

export type ApiClient = ReturnType<typeof createApiClient>
