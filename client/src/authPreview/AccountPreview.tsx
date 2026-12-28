import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import { AccountActions, PasswordReset } from './AccountActions.tsx'
import { GoogleContinue } from './GoogleContinue.tsx'
import { GoogleLink } from './GoogleLink.tsx'
import { clearHint, googleReturn, leaveReturn, type GoogleEntry, type GoogleHint } from './googleReturn.ts'
import { canRegister, GoogleRegistration, Registration } from './Registration.tsx'
import { openPreviewSession, type PreviewAccount, type PreviewSession } from './session.ts'
import { SignIn } from './SignIn.tsx'
import './accountPreview.css'

/** The private page for checking accounts without the game. */
export default function AccountPreview({ origin }: { origin: string }) {
  return <main className="expedition-ui account-preview"><AccountPanel origin={origin} entry="account-preview" title="Account preview" /></main>
}

type Screen = 'sign-in' | 'register' | 'google-registration' | 'password-reset' | 'help'
const headings: Readonly<Record<Screen, string>> = {
  'sign-in': 'Sign in', register: 'Create account', 'google-registration': 'Finish your account',
  'password-reset': 'Reset your password', help: 'Account help',
}
interface Notice { readonly text: string; readonly error?: boolean }

/** Core has already said that nobody is signed in and that no registration is open. */
function returnNotice(hint: GoogleHint | undefined): Notice | undefined {
  if (hint === 'canceled') return { text: 'Google sign-in was canceled.' }
  if (hint === 'registration') return { error: true, text: 'Your registration with Google has expired. Continue with Google to start again.' }
  if (hint) return { error: true, text: 'Google sign-in could not be completed. Try again, or sign in with your password.' }
}

/** Account access. `onPlay` adds a way into the online world for an eligible account. */
export function AccountPanel({ origin, entry, title, onPlay }: { origin: string; entry: GoogleEntry; title: string; onPlay?: () => void }) {
  const transport = useMemo(() => openPreviewSession(origin), [origin])
  const [session, setSession] = useState<PreviewSession>()
  const [screen, setScreen] = useState<Screen>('sign-in')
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

  function open(next: Screen, message?: Notice) {
    setNotice(message)
    setScreen(next)
    leaveReturn(entry)
  }
  function signedOut() {
    setSession({ kind: 'anonymous' })
    open('sign-in')
  }
  async function recheck() {
    setChecking(true)
    // What Google's return said stops mattering once this page has left that address.
    show(await check(googleReturn(entry, location) && returned))
    setChecking(false)
  }
  async function finishGoogle(accepted: boolean) {
    const result = await check({})
    if (result.next.kind === 'unavailable') return 'unavailable' as const
    if (result.pending) return 'retry' as const
    show({ ...result, notice: result.next.kind === 'account' ? undefined : accepted ?
      { text: 'Account created. Continue with Google to sign in.' } : returnNotice('registration') })
    return 'done' as const
  }
  async function signOut() {
    setChecking(true)
    const next = await transport.logout()
    if (next.kind === 'anonymous') signedOut()
    else setSession(next)
    setChecking(false)
  }

  return <section className="ui-panel account-preview__panel" aria-labelledby="account-heading">
    <p className="ui-eyebrow">{title}</p>
    <h2 id="account-heading" className={session?.kind === 'account' ? 'account-name' : undefined} ref={heading} tabIndex={-1}>{session?.kind === 'account' ? session.account.username :
      session?.kind === 'anonymous' ? headings[screen] : 'Account'}</h2>
    {!session && <StatusMessage>Checking session…</StatusMessage>}
    {session?.kind === 'unavailable' && <>
      <StatusMessage>The account service is unavailable.</StatusMessage>
      <Button pending={checking} onClick={() => { void recheck() }}>Try again</Button>
    </>}
    {session?.kind === 'anonymous' && <>
      {notice && <StatusMessage priority={notice.error ? 'error' : 'status'}>{notice.text}</StatusMessage>}
      {screen === 'sign-in' && <SignIn transport={transport} onSession={next => { setNotice(undefined); setSession(next) }}
        onForgotten={() => open('password-reset')} />}
      {screen === 'register' && <Registration transport={transport} onRequested={() => open('sign-in',
        { text: 'If registration can be completed, check your email for further instructions.' })} />}
      {screen === 'google-registration' && <GoogleRegistration transport={transport} onSettled={finishGoogle} />}
      {screen === 'password-reset' && <PasswordReset transport={transport} />}
      {screen === 'help' && <AccountActions transport={transport} authenticated={false} onAnonymous={signedOut} />}
      {(screen === 'sign-in' || screen === 'register') && <>
        <p className="account-or"><span>or</span></p>
        <GoogleContinue transport={transport} entry={entry} />
      </>}
      <div className="account-other">
        {screen === 'sign-in' ? <>
          {canRegister && <p>New to Salimon? <button type="button" className="account-link" onClick={() => open('register')}>Create account</button></p>}
          <button type="button" className="account-link" onClick={() => open('help')}>Other account help</button>
        </> : <button type="button" className="account-link" onClick={() => open('sign-in')}>
          {screen === 'google-registration' ? 'Cancel and return to sign in' : 'Back to sign in'}</button>}
      </div>
    </>}
    {session?.kind === 'account' && <>
      <AccountStatus account={session.account} />
      <div className="account-preview__actions">
        {onPlay && session.account.gameplayAccess && <Button pending={checking} onClick={onPlay}>Enter the world</Button>}
        <Button variant="secondary" pending={checking} onClick={() => { void recheck() }}>Check session</Button>
        <Button variant="secondary" pending={checking} onClick={() => { void signOut() }}>Sign out</Button>
      </div>
      <details className="account-manage">
        <summary>Manage account</summary>
        <GoogleLink transport={transport} onAnonymous={signedOut} />
        <AccountActions transport={transport} authenticated onAnonymous={signedOut} />
      </details>
    </>}
  </section>
}

function AccountStatus({ account }: { account: PreviewAccount }) {
  return <>
    <StatusMessage>{account.gameplayAccess ? 'Your account is eligible for gameplay.' : 'Gameplay access is unavailable for this account.'}</StatusMessage>
    {!account.emailVerified && <p>Verify your email. The verification grace period ends <time dateTime={account.verificationDeadline}>{new Date(account.verificationDeadline).toLocaleString()}</time>.</p>}
  </>
}
