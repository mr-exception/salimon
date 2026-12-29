import { report } from '../clientLog.ts'
import { previewApiOrigin } from './config.ts'
import type { GoogleEntry } from './googleReturn.ts'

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

export type AccountAction =
  | { route: 'register'; body: { username: string; email: string; password: string; captcha: string; termsVersion: string; privacyVersion: string }; protected: false }
  | { route: 'complete-registration'; body: { username: string; termsVersion: string; privacyVersion: string }; protected: false }
  | { route: 'google/link/complete'; body: Record<string, never>; protected: true }
  | { route: 'resend-verification' | 'forgot-password' | 'request-email-change'; body: { email: string }; protected: boolean }
  | { route: 'request-reactivation'; body: { identifier: string }; protected: false }
  | { route: 'correct-unverified-email'; body: { email: string; newEmail: string; password: string }; protected: false }
  | { route: 'set-password'; body: { password: string }; protected: true }
  | { route: 'change-password'; body: { oldPassword: string; password: string }; protected: true }
  | { route: 'delete-account'; body: { confirm: true }; protected: true }
  | { route: 'logout-all'; body: Record<string, never>; protected: true }

export type ActionResult = 'accepted' | 'anonymous' | 'rejected' | 'unavailable'
export interface ListedSession { readonly id: string; readonly current: boolean; readonly createdAt: string }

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
  const send = async (route: 'me' | 'csrf' | 'refresh' | 'login' | 'logout' | 'google' | 'google/link' | 'google/pending' | 'sessions' | `sessions/${string}` | AccountAction['route'], options: RequestInit = {}) => {
    // The rest of the address of a session is its ID.
    const details = { route: route.split('/')[0] === 'sessions' ? 'sessions' : route, method: options.method ?? 'GET' }
    try {
      const response = await request(prefix + route, { ...options, credentials: 'include', cache: 'no-store', redirect: 'error' })
      // Core refuses with other codes on purpose, such as 401 before signing in.
      if (response.status >= 500) report('error', 'account request failed', { ...details, status: response.status, requestId: response.headers.get('x-request-id') })
      return response
    } catch (error) {
      report('error', 'account request got no answer', details, error)
      throw error
    }
  }

  async function readAccount(response: Response): Promise<PreviewSession> {
    if (response.status === 401) return anonymous
    if (!response.ok) return unavailable
    return accountResult(await response.json())
  }

  async function csrfFrom(response: Response): Promise<string | undefined> {
    const { csrf } = await response.json() as { csrf?: unknown }
    return typeof csrf === 'string' && /^[A-Za-z0-9_-]{43}$/.test(csrf) ? csrf : undefined
  }

  async function mutation(route: Parameters<typeof send>[0], options: RequestInit, authorized: boolean): Promise<ActionResult> {
    try {
      const headers = new Headers(options.headers)
      if (authorized) {
        const reply = await send('csrf')
        if (reply.status === 401) return 'anonymous'
        if (!reply.ok) return 'unavailable'
        const csrf = await csrfFrom(reply)
        if (!csrf) return 'unavailable'
        headers.set('x-csrf-token', csrf)
      }
      const response = await send(route, { ...options, headers })
      if (response.ok) return 'accepted'
      if (authorized && response.status === 401) return 'anonymous'
      return response.status < 500 && response.status !== 429 ? 'rejected' : 'unavailable'
    } catch {
      return 'unavailable'
    }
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
    /** Ask for Google's address: to link the signed-in account, or to come back to the screen that a sign-in starts from. */
    async beginGoogle(purpose: 'link' | GoogleEntry, captcha: string): Promise<string | ActionResult> {
      const link = purpose === 'link'
      try {
        const headers = new Headers({ 'content-type': 'application/json' })
        if (link) {
          const reply = await send('csrf')
          if (reply.status === 401) return 'anonymous'
          const csrf = reply.ok ? await csrfFrom(reply) : undefined
          if (!csrf) return 'unavailable'
          headers.set('x-csrf-token', csrf)
        }
        const result = await send(link ? 'google/link' : 'google', { method: 'POST', headers, 
          body: JSON.stringify({ ...(captcha && { captcha }), ...(!link && { returnTo: purpose }) }) })
        if (!result.ok) return result.status < 500 ? 'rejected' : 'unavailable'
        const { authorizationUrl } = await result.json() as { authorizationUrl?: string }
        const url = new URL(authorizationUrl ?? '')
        return url.origin === 'https://accounts.google.com' && url.pathname === '/o/oauth2/v2/auth' &&
          !url.username && !url.password && !url.hash ? url.href : 'rejected'
      } catch { return 'unavailable' }
    },
    /** Whether this browser came back from Google as a new player and can still choose a username. */
    async pendingRegistration(): Promise<boolean | 'unavailable'> {
      try {
        const response = await send('google/pending')
        if (!response.ok) return response.status < 500 ? false : 'unavailable'
        const { pending } = await response.json() as { pending?: unknown }
        return pending === true
      } catch { return 'unavailable' }
    },
    unlinkGoogle() {
      return mutation('google/link', { method: 'DELETE' }, true)
    },
    act(action: AccountAction) {
      return mutation(action.route, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(action.body) }, action.protected)
    },
    revoke(id: string): Promise<ActionResult> {
      if (!/^[a-f0-9-]{36}$/.test(id)) return Promise.resolve('rejected')
      return mutation(`sessions/${id}`, { method: 'DELETE' }, true)
    },
    async listSessions(): Promise<readonly ListedSession[] | 'anonymous' | 'unavailable'> {
      try {
        const response = await send('sessions')
        if (response.status === 401) return 'anonymous'
        if (!response.ok) return 'unavailable'
        const rows: unknown = await response.json()
        if (!Array.isArray(rows) || !rows.every(row => row && typeof row.id === 'string' &&
            /^[a-f0-9-]{36}$/.test(row.id) && typeof row.current === 'boolean' &&
            typeof row.createdAt === 'string' && Number.isFinite(Date.parse(row.createdAt)))) return 'unavailable'
        return rows.map(({ id, current, createdAt }) => ({ id, current, createdAt }))
      } catch {
        return 'unavailable'
      }
    },
    async login(identifier: string, password: string, captcha?: string): Promise<PreviewSession> {
      try {
        const response = await send('login', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier, password, ...(captcha ? { captcha } : {}) }) })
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
export type AccountTransport = ReturnType<typeof openPreviewSession>
