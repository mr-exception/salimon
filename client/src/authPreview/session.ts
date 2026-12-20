import { previewApiOrigin } from './config.ts'

export interface PreviewAccount {
  readonly username: string
  readonly emailVerified: boolean
  readonly verificationDeadline: string
  readonly gameplayAccess: boolean
}

export type PreviewSession =
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'account'; readonly account: PreviewAccount }

const anonymous = { kind: 'anonymous' } as const
const unavailable = { kind: 'unavailable' } as const

function accountResult(value: unknown): PreviewSession {
  if (!value || typeof value !== 'object') return unavailable
  const { username, emailVerified, verificationDeadline, accountAccess, gameplayAccess } = value as Record<string, unknown>
  if (typeof username !== 'string' || !username || typeof emailVerified !== 'boolean' ||
      typeof verificationDeadline !== 'string' || !Number.isFinite(Date.parse(verificationDeadline)) ||
      accountAccess !== true || typeof gameplayAccess !== 'boolean') return unavailable
  return { kind: 'account', account: { username, emailVerified, verificationDeadline, gameplayAccess } }
}

/**
 * The caller must supply a trusted, explicitly configured preview origin. Only Core sees session
 * cookies. The refresh CSRF value exists for one request and account views expose no session material.
 */
export function openPreviewSession(apiOrigin: string, request: typeof fetch = fetch) {
  const origin = previewApiOrigin(apiOrigin)
  if (!origin) throw new Error('Invalid private account preview API origin')
  const prefix = origin + '/api/v1/auth/'
  const send = (route: 'me' | 'csrf' | 'refresh' | 'login' | 'logout', options: RequestInit = {}) =>
    request(prefix + route, { ...options, credentials: 'include', cache: 'no-store', redirect: 'error' })

  async function readAccount(response: Response): Promise<PreviewSession> {
    if (response.status === 401) return anonymous
    if (!response.ok) return unavailable
    return accountResult(await response.json())
  }

  async function csrfFrom(response: Response): Promise<string | undefined> {
    const { csrf } = await response.json() as { csrf?: unknown }
    return typeof csrf === 'string' && /^[A-Za-z0-9_-]{43}$/.test(csrf) ? csrf : undefined
  }

  async function restore(): Promise<PreviewSession> {
    try {
      const account = await send('me')
      if (account.status !== 401) return await readAccount(account)
      const csrfReply = await send('csrf')
      if (csrfReply.status === 401) return anonymous
      if (!csrfReply.ok) return unavailable
      const csrf = await csrfFrom(csrfReply)
      if (!csrf) return unavailable
      const refreshed = await send('refresh', {
        method: 'POST', headers: { 'x-csrf-token': csrf, 'x-refresh-request': crypto.randomUUID() },
      })
      if (refreshed.status === 401) return anonymous
      if (!refreshed.ok && refreshed.status !== 409) return unavailable
      // Another caller may already have rotated the cookie. Check the server view once with the current cookie.
      return await readAccount(await send('me'))
    } catch {
      return unavailable
    }
  }

  async function restoreWithBrowserLock() {
    // Tabs in the preview's origin share the Core cookies and one refresh rotation at a time.
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
    return locks ? locks.request('salimon-b1-session:' + origin, restore).catch(() => unavailable) : restore()
  }

  let pending: Promise<PreviewSession> | undefined
  return {
    async login(identifier: string, password: string): Promise<PreviewSession> {
      try {
        const response = await send('login', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier, password }) })
        if (response.status === 401 || response.status === 403) return anonymous
        if (!response.ok) return unavailable
        return await readAccount(await send('me'))
      } catch {
        return unavailable
      }
    },
    async logout(): Promise<PreviewSession> {
      try {
        const reply = await send('csrf')
        if (reply.status === 401) return anonymous
        if (!reply.ok) return unavailable
        const csrf = await csrfFrom(reply)
        if (!csrf) return unavailable
        const response = await send('logout', { method: 'POST', headers: { 'x-csrf-token': csrf } })
        return response.status === 204 || response.status === 401 ? anonymous : unavailable
      } catch {
        return unavailable
      }
    },
    read() {
      return pending ??= restoreWithBrowserLock().finally(() => { pending = undefined })
    },
  }
}
