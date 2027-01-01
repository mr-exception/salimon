import { errorCategory } from '../../diagnostics'

export type Failure = 'timeout' | 'network' | 'rate_limited' | 'unavailable' | 'refused' | 'too_large' | 'malformed' | 'incomplete' | 'internal'
/** Another try can only help with these. */
export const passing = new Set<Failure>(['timeout', 'network', 'rate_limited', 'unavailable'])

export class SourceError extends Error {
  constructor(readonly category: Failure, readonly retryAfterMs?: number, options?: ErrorOptions) { super('Source failed: ' + category, options) }
}

export interface FetchLimits { readonly timeoutMs: number; readonly maximumBytes: number }
export const fetchLimits: FetchLimits = { timeoutMs: 120_000, maximumBytes: 8 * 1024 * 1024 }

function retryAfter(value: string | null, now: number) {
  if (!value) return undefined
  const wait = /^\d{1,6}$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now
  return Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined
}

/** One bounded request to a host that the adapter names. It follows no redirect and sends nothing about this server. */
export async function requestSource({ url, body }: { readonly url: string; readonly body?: string }, hosts: readonly string[], signal: AbortSignal, limits = fetchLimits, send: typeof fetch = fetch) {
  const target = new URL(url)
  if (target.protocol !== 'https:' || !hosts.includes(target.host) || target.username || target.password) throw new SourceError('refused')
  const timeout = AbortSignal.timeout(limits.timeoutMs), either = AbortSignal.any([signal, timeout])
  try {
    const response = await send(target, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: either,
      headers: { 'User-Agent': 'catalog-import/1', ...(body !== undefined && { 'Content-Type': 'application/x-www-form-urlencoded' }) }, ...(body !== undefined && { body }) })
    const wait = retryAfter(response.headers.get('retry-after'), Date.now())
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new SourceError(response.status === 429 ? 'rate_limited' : response.status >= 500 || response.status === 408 ? 'unavailable' : 'refused', wait)
    }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength
      // The stated length can be missing or wrong, so this counts what really arrives.
      if (size > limits.maximumBytes) throw new SourceError('too_large')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  } catch (error) {
    if (error instanceof SourceError || signal.aborted) throw error
    throw new SourceError(timeout.aborted || errorCategory(error) === 'timeout' ? 'timeout' : 'network', undefined, { cause: error })
  }
}
