import { useEffect, useRef, useState, type FormEvent } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import type { ActionResult, openPreviewSession } from './session.ts'

type Transport = ReturnType<typeof openPreviewSession>
interface TurnstileApi {
  render: (element: HTMLElement, options: { sitekey: string; action: string; callback: (token: string) => void;
    'expired-callback': () => void; 'error-callback': () => void }) => string
  remove: (id: string) => void
  reset: (id: string) => void
}
const widgetWindow = window as Window & { turnstile?: TurnstileApi }
let widgetLoad: Promise<TurnstileApi> | undefined
function loadWidget() {
  return widgetLoad ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.onload = () => widgetWindow.turnstile ? resolve(widgetWindow.turnstile) : reject(Error('Verification unavailable'))
    script.onerror = () => { script.remove(); widgetLoad = undefined; reject(Error('Verification unavailable')) }
    document.head.append(script)
  })
}

function publicLink(value: unknown) {
  if (typeof value !== 'string') return
  try { const url = new URL(value); if (url.protocol === 'https:' && !url.username && !url.password) return url.href } catch { return }
}

const termsVersion = import.meta.env.VITE_B1_TERMS_VERSION as string | undefined
const privacyVersion = import.meta.env.VITE_B1_PRIVACY_VERSION as string | undefined
const terms = publicLink(import.meta.env.VITE_B1_TERMS_URL)
const privacy = publicLink(import.meta.env.VITE_B1_PRIVACY_URL)
const sitekey = import.meta.env.VITE_B1_TURNSTILE_SITE_KEY as string | undefined
const policies = terms && privacy && termsVersion && privacyVersion ? { termsVersion, privacyVersion, terms, privacy } : undefined

export function Registration({ transport, authenticated, onSession, onAnonymous }: {
  transport: Transport; authenticated: boolean; onSession(): Promise<void>; onAnonymous(): void
}) {
  const [mode, setMode] = useState<'register' | 'google' | 'complete'>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [captcha, setCaptcha] = useState('')
  const [authorization, setAuthorization] = useState('')
  const element = useRef<HTMLDivElement>(null)
  const widget = useRef<{ api: TurnstileApi; id: string } | undefined>(undefined)

  useEffect(() => {
    if (!sitekey || !element.current || (mode !== 'register' && mode !== 'google')) return
    let active = true
    const mount = element.current
    void loadWidget().then(api => {
      if (!active) return
      const id = api.render(mount, { sitekey, action: mode === 'register' ? 'register' : 'oidc', callback: setCaptcha,
        'expired-callback': () => setCaptcha(''), 'error-callback': () => { setCaptcha(''); setMessage('Verification unavailable. Try again.') } })
      widget.current = { api, id }
    }).catch(() => { if (active) setMessage('Verification unavailable. Try again.') })
    return () => { active = false; if (widget.current) widget.current.api.remove(widget.current.id); widget.current = undefined }
  }, [mode])

  function report(result: ActionResult, accepted: string) {
    if (result === 'anonymous') onAnonymous()
    setMessage(result === 'accepted' ? accepted : result === 'unavailable' ?
      'The account service is unavailable. Try again.' : 'Unable to complete the request. Check your details or start again.')
  }
  function select(next: typeof mode) {
    setCaptcha(''); setAuthorization(''); setMessage(''); setMode(next)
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
    setCaptcha('')
    if (widget.current) widget.current.api.reset(widget.current.id)
    setBusy(false)
  }
  async function startGoogle() {
    setBusy(true); setAuthorization(''); setMessage('')
    const result = await transport.beginGoogle(authenticated, captcha)
    if (result.startsWith('https://')) setAuthorization(result)
    else report(result as ActionResult, '')
    setCaptcha('')
    if (widget.current) widget.current.api.reset(widget.current.id)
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
    {message && <StatusMessage>{message}</StatusMessage>}
  </section>
}
