import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clearHint, googleReturn, leaveReturn, type GoogleEntry, type GoogleHint } from './googleReturn.ts'
import { openPreviewSession, type PreviewSession } from './session.ts'

/** What a player without a session can do. */
export type AuthenticationScreen = 'sign-in' | 'register' | 'google-registration' | 'password-reset' | 'help'
export interface Notice { readonly text: string; readonly error?: boolean }

/** Core has already said that nobody is signed in and that no registration is open. */
function returnNotice(hint: GoogleHint | undefined): Notice | undefined {
  if (hint === 'canceled') return { text: 'Google sign-in was canceled.' }
  if (hint === 'registration') return { error: true, text: 'Your registration with Google has expired. Continue with Google to start again.' }
  if (hint) return { error: true, text: 'Google sign-in could not be completed. Try again, or sign in with your password.' }
}

/**
 * The account of this browser as Core sees it, and the screen that a player without one is on.
 * The page that holds it decides what to show. `session` is undefined until Core has answered once.
 */
export function useAccount(origin: string, entry: GoogleEntry) {
  const transport = useMemo(() => openPreviewSession(origin), [origin])
  const [session, setSession] = useState<PreviewSession>()
  const [screen, setScreen] = useState<AuthenticationScreen>('sign-in')
  const [notice, setNotice] = useState<Notice>()
  const [checking, setChecking] = useState(false)
  const [returned] = useState(() => googleReturn(entry, location))
  const heading = useRef<HTMLHeadingElement>(null)
  const settled = useRef(false)

  /** The session decides first, then an unfinished registration. The hint only explains why there is neither. */
  const check = useCallback(async (after?: { hint?: GoogleHint }) => {
    const next = await transport.read()
    const pending = next.kind === 'anonymous' && after ? await transport.pendingRegistration() : false
    return { next: pending === 'unavailable' ? { kind: 'unavailable' } as const : next, pending: pending === true,
      notice: next.kind === 'anonymous' && !pending ? returnNotice(after?.hint) : undefined }
  }, [transport])
  const show = useCallback(({ next, pending, notice }: Awaited<ReturnType<typeof check>>) => {
    setSession(next)
    if (next.kind === 'unavailable') return
    setNotice(notice)
    setScreen(pending ? 'google-registration' : 'sign-in')
    if (!pending) leaveReturn(entry)
  }, [entry])

  useEffect(() => {
    let current = true
    clearHint(entry)
    void check(returned).then(result => { if (current) show(result) })
    return () => { current = false }
  }, [check, show, returned, entry])

  // Move the focus with the screen, but leave it alone on the first one.
  const place = session?.kind === 'anonymous' ? screen : session?.kind
  useEffect(() => {
    if (!place) return
    if (settled.current) heading.current?.focus()
    settled.current = true
  }, [place])

  function open(next: AuthenticationScreen, message?: Notice) {
    setNotice(message)
    setScreen(next)
    leaveReturn(entry)
  }
  function signedOut() {
    setSession({ kind: 'anonymous' })
    open('sign-in')
  }

  return {
    transport, entry, session, screen, notice, checking, heading, open, signedOut,
    signedIn(next: PreviewSession) { setNotice(undefined); setSession(next) },
    async recheck() {
      setChecking(true)
      // What Google's return said stops mattering once this page has left that address.
      show(await check(googleReturn(entry, location) && returned))
      setChecking(false)
    },
    async finishGoogle(accepted: boolean) {
      const result = await check({})
      if (result.next.kind === 'unavailable') return 'unavailable' as const
      if (result.pending) return 'retry' as const
      show({ ...result, notice: result.next.kind === 'account' ? undefined : accepted ?
        { text: 'Account created. Continue with Google to sign in.' } : returnNotice('registration') })
      return 'done' as const
    },
    async signOut() {
      setChecking(true)
      const next = await transport.logout()
      if (next.kind === 'anonymous') signedOut()
      else setSession(next)
      setChecking(false)
    },
  }
}
export type AccountState = ReturnType<typeof useAccount>
