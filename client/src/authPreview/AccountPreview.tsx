import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { openPreviewSession, type PreviewSession } from './session.ts'
import { turnstileSiteKey, useTurnstile } from './turnstile.ts'
import { Registration } from './Registration.tsx'
import { AccountActions } from './AccountActions.tsx'
import './accountPreview.css'

/** The private page for checking accounts without the game. */
export default function AccountPreview({ origin }: { origin: string }) {
  return <main className="expedition-ui account-preview"><AccountPanel origin={origin} title="Account preview" /></main>
}

/** Account access. `onPlay` adds a way into the online world for an eligible account. */
export function AccountPanel({ origin, title, onPlay }: { origin: string; title: string; onPlay?: () => void }) {
  const transport = useMemo(() => openPreviewSession(origin), [origin])
  const [session, setSession] = useState<PreviewSession>()
  const [busy, setBusy] = useState(false)
  const [rejected, setRejected] = useState(false)
  const [verification, setVerification] = useState(false)
  const passwordInput = useRef<HTMLInputElement>(null)
  const { element, token, error, reset } = useTurnstile(verification && session?.kind === 'anonymous' ? 'login' : undefined)

  useEffect(() => {
    let current = true
    void transport.read().then(result => { if (current) setSession(result) })
    return () => { current = false }
  }, [transport])

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    if (busy || (verification && !token)) return
    const password = String(fields.get('password') ?? '')
    if (passwordInput.current) passwordInput.current.value = ''
    setBusy(true)
    const next = await transport.login(String(fields.get('identifier') ?? ''), password, verification ? token : undefined)
    if (verification) reset()
    if (next.kind !== 'anonymous') setVerification(false)
    setRejected(next.kind === 'anonymous')
    setSession(next)
    setBusy(false)
  }

  async function checkSession() {
    setRejected(false)
    setBusy(true)
    setSession(await transport.read())
    setBusy(false)
  }

  async function signOut() {
    setRejected(false)
    setBusy(true)
    setSession(await transport.logout())
    setBusy(false)
  }

  return <section className="ui-panel account-preview__panel" aria-labelledby="account-heading">
      <h2 id="account-heading">{title}</h2>
      {!session && <StatusMessage>Checking session…</StatusMessage>}
      {session?.kind === 'unavailable' && <>
        <StatusMessage>The account service is unavailable.</StatusMessage>
        <button className="ui-button" disabled={busy} onClick={() => { void checkSession() }}>Try again</button>
      </>}
      {session?.kind === 'anonymous' && <form onSubmit={event => { void signIn(event) }}>
        {rejected && <StatusMessage priority="error">Unable to sign in. Check your credentials and try again.</StatusMessage>}
        <label>Username or email<input name="identifier" autoComplete="username" required maxLength={254} /></label>
        <label>Password<input ref={passwordInput} name="password" type="password" autoComplete="current-password" required maxLength={256} /></label>
        {verification && <>
          <p>Complete verification, then sign in.</p>
          <div ref={element} />
          {error && <>
            <StatusMessage priority="error">Verification is unavailable.</StatusMessage>
            <button type="button" className="ui-button" onClick={reset}>Retry verification</button>
          </>}
          <button type="button" className="ui-button ui-button--secondary" disabled={busy}
            onClick={() => { reset(); setVerification(false); if (passwordInput.current) passwordInput.current.value = ''; passwordInput.current?.focus() }}>Cancel verification</button>
        </>}
        <button className="ui-button" disabled={busy || (verification && !token)}>Sign in</button>
        {rejected && !verification && turnstileSiteKey &&
          <button type="button" className="ui-button ui-button--secondary" disabled={busy}
            onClick={() => { reset(); setVerification(true) }}>Try with verification</button>}
      </form>}
      {session?.kind === 'account' && <>
        <h3>{session.account.username}</h3>
        <StatusMessage>{session.account.gameplayAccess ? 'Your account is eligible for gameplay.' : 'Gameplay access is unavailable for this account.'}</StatusMessage>
        {!session.account.emailVerified && <p>Verify your email. The verification grace period ends <time dateTime={session.account.verificationDeadline}>{new Date(session.account.verificationDeadline).toLocaleString()}</time>.</p>}
        <div className="account-preview__actions">
          {onPlay && session.account.gameplayAccess &&
            <button className="ui-button" disabled={busy} onClick={onPlay}>Enter the world</button>}
          <button className="ui-button ui-button--secondary" disabled={busy} onClick={() => { void checkSession() }}>Check session</button>
          <button className="ui-button" disabled={busy} onClick={() => { void signOut() }}>Sign out</button>
        </div>
      </>}
      {(session?.kind === 'anonymous' || session?.kind === 'account') &&
        <Registration key={'registration-' + session.kind} transport={transport} authenticated={session.kind === 'account'}
          onSession={checkSession} onAnonymous={() => setSession({ kind: 'anonymous' })} />}
      {(session?.kind === 'anonymous' || session?.kind === 'account') &&
        <AccountActions key={session.kind} transport={transport} authenticated={session.kind === 'account'}
          onAnonymous={() => setSession({ kind: 'anonymous' })} />}
    </section>
}
