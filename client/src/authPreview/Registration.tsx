import { useState, type FormEvent } from 'react'
import { turnstileSiteKey as sitekey, useTurnstile } from './turnstile.ts'
import { StatusMessage } from '../ui/Feedback.tsx'
import type { ActionResult, openPreviewSession } from './session.ts'

type Transport = ReturnType<typeof openPreviewSession>
function publicLink(value: unknown) {
  if (typeof value !== 'string') return
  try { const url = new URL(value); if (url.protocol === 'https:' && !url.username && !url.password) return url.href } catch { return }
}

const termsVersion = import.meta.env.VITE_B1_TERMS_VERSION as string | undefined
const privacyVersion = import.meta.env.VITE_B1_PRIVACY_VERSION as string | undefined
const terms = publicLink(import.meta.env.VITE_B1_TERMS_URL)
const privacy = publicLink(import.meta.env.VITE_B1_PRIVACY_URL)
const policies = terms && privacy && termsVersion && privacyVersion ? { termsVersion, privacyVersion, terms, privacy } : undefined

export function Registration({ transport, authenticated, onSession, onAnonymous }: {
  transport: Transport; authenticated: boolean; onSession(): Promise<void>; onAnonymous(): void
}) {
  const [mode, setMode] = useState<'register' | 'google' | 'complete'>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [authorization, setAuthorization] = useState('')
  const { element, token: captcha, error, reset } = useTurnstile(
    mode === 'register' ? 'register' : mode === 'google' ? 'oidc' : undefined)

  function report(result: ActionResult, accepted: string) {
    if (result === 'anonymous') onAnonymous()
    setMessage(result === 'accepted' ? accepted : result === 'unavailable' ?
      'The account service is unavailable. Try again.' : 'Unable to complete the request. Check your details or start again.')
  }
  function select(next: typeof mode) {
    reset(); setAuthorization(''); setMessage(''); setMode(next)
  }
  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!policies) return
    const form = event.currentTarget
    const data = new FormData(form)
    const policy = { username: String(data.get('username')), termsVersion: policies.termsVersion, privacyVersion: policies.privacyVersion }
    const request = mode === 'register' ? transport.act({ route: 'register', protected: false,
      body: { ...policy, email: String(data.get('email')), password: String(data.get('password')), captcha } }) :
      transport.act({ route: 'complete-registration', protected: false, body: policy })
    form.reset()
    setBusy(true)
    report(await request, mode === 'register' ? 'If registration can be completed, check your email for further instructions.' :
      'Account created. Continue with Google to sign in.')
    reset()
    setBusy(false)
  }
  async function startGoogle() {
    setBusy(true); setAuthorization(''); setMessage('')
    const result = await transport.beginGoogle(authenticated, captcha)
    if (result.startsWith('https://')) setAuthorization(result)
    else report(result as ActionResult, '')
    reset()
    setBusy(false)
  }
  async function linkGoogle(unlink: boolean) {
    setBusy(true)
    report(await (unlink ? transport.unlinkGoogle() :
      transport.act({ route: 'google/link/complete', protected: true, body: {} })), unlink ? 'Google unlinked.' : 'Google linked.')
    setBusy(false)
  }

  return <section className="account-preview__management" aria-label="Registration and Google">
    <div className="account-preview__actions">
      {!authenticated && sitekey && policies && <button className="ui-button" disabled={busy} onClick={() => select('register')}>Create account</button>}
      <button className="ui-button" disabled={busy} onClick={() => select('google')}>{authenticated ? 'Link Google' : 'Continue with Google'}</button>
      {authenticated && <button className="ui-button ui-button--secondary" disabled={busy} onClick={() => { void linkGoogle(true) }}>Unlink Google</button>}
    </div>
    {mode === 'google' && <>
      {sitekey && <div ref={element} />}
      {!authorization && <button className="ui-button" disabled={busy} onClick={() => { void startGoogle() }}>Start Google authorization</button>}
      {authorization && <>
        <a className="ui-button" href={authorization} target="_blank" rel="noopener noreferrer">Open Google in a new tab</a>
        <p>After Google returns an outcome, return here to continue. If authorization failed, start again.</p>
        <div className="account-preview__actions">
          {authenticated ? <button className="ui-button" disabled={busy} onClick={() => { void linkGoogle(false) }}>Confirm Google link</button> : <>
            <button className="ui-button" disabled={busy} onClick={() => { void onSession() }}>Check Google sign-in</button>
            {policies && <button className="ui-button" disabled={busy} onClick={() => select('complete')}>Finish Google registration</button>}
          </>}
          <button className="ui-button ui-button--secondary" disabled={busy} onClick={() => select('google')}>Start again</button>
        </div>
      </>}
    </>}
    {!authenticated && policies && (mode === 'register' || mode === 'complete') &&
      <form key={mode} onSubmit={event => { void register(event) }}>
        <label>New username<input name="username" autoComplete="username" required maxLength={32} /></label>
        {mode === 'register' && <>
          <label>New account email<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
          <label>New account password<input name="password" type="password" autoComplete="new-password" required maxLength={256} /></label>
          <div ref={element} />
        </>}
        <label><input name="consent" type="checkbox" required /> I accept the <a href={policies.terms} target="_blank" rel="noreferrer">terms</a> and <a href={policies.privacy} target="_blank" rel="noreferrer">privacy policy</a>.</label>
        <button className="ui-button" disabled={busy || (mode === 'register' && !captcha)}>{mode === 'register' ? 'Register account' : 'Create Google account'}</button>
      </form>}
    {error && <StatusMessage priority="error">Verification unavailable. Start again.</StatusMessage>}
    {message && <StatusMessage>{message}</StatusMessage>}
  </section>
}
