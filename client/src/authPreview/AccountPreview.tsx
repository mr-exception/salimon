import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { openPreviewSession, type PreviewSession } from './session.ts'
import { Registration } from './Registration.tsx'
import { AccountActions } from './AccountActions.tsx'
import './accountPreview.css'

export default function AccountPreview({ origin }: { origin: string }) {
  const transport = useMemo(() => openPreviewSession(origin), [origin])
  const [session, setSession] = useState<PreviewSession>()
  const [busy, setBusy] = useState(false)
  const [rejected, setRejected] = useState(false)

  useEffect(() => {
    let current = true
    void transport.read().then(result => { if (current) setSession(result) })
    return () => { current = false }
  }, [transport])

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const password = String(fields.get('password') ?? '')
    form.reset()
    setBusy(true)
    const next = await transport.login(String(fields.get('identifier') ?? ''), password)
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

  return <main className="expedition-ui account-preview">
    <section className="ui-panel account-preview__panel" aria-labelledby="account-heading">
      <h1 id="account-heading">Account preview</h1>
      {!session && <StatusMessage>Checking session…</StatusMessage>}
      {session?.kind === 'unavailable' && <>
        <StatusMessage>The account service is unavailable.</StatusMessage>
        <button className="ui-button" disabled={busy} onClick={() => { void checkSession() }}>Try again</button>
      </>}
      {session?.kind === 'anonymous' && <form onSubmit={event => { void signIn(event) }}>
        {rejected && <StatusMessage priority="error">Unable to sign in. Check your credentials and try again.</StatusMessage>}
        <label>Username or email<input name="identifier" autoComplete="username" required maxLength={254} /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required maxLength={256} /></label>
        <button className="ui-button" disabled={busy}>Sign in</button>
      </form>}
      {session?.kind === 'account' && <>
        <h2>{session.account.username}</h2>
        <StatusMessage>{session.account.gameplayAccess ? 'Your account is eligible for gameplay.' : 'Gameplay access is unavailable for this account.'}</StatusMessage>
        {!session.account.emailVerified && <p>Verify your email. The verification grace period ends <time dateTime={session.account.verificationDeadline}>{new Date(session.account.verificationDeadline).toLocaleString()}</time>.</p>}
        <div className="account-preview__actions">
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
  </main>
}
