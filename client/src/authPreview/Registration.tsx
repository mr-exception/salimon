import { useRef, useState, type FormEvent } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import { Consent, policies, UsernameField } from './policies.tsx'
import type { AccountTransport } from './session.ts'
import { turnstileSiteKey, useTurnstile } from './turnstile.ts'
import { useTask } from './useTask.ts'

const outage = 'The account service is unavailable. Try again.'
export const canRegister = Boolean(turnstileSiteKey && policies)

/** A new account with a password. Core never says whether a name or an address is taken. */
export function Registration({ transport, onRequested }: { transport: AccountTransport; onRequested(): void }) {
  const [message, setMessage] = useState('')
  const { busy, run } = useTask()
  const password = useRef<HTMLInputElement>(null)
  const { element, token, error, reset } = useTurnstile('register')
  if (!policies) return null
  const accepted = policies

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!token) return
    const data = new FormData(event.currentTarget)
    void run(async () => {
      setMessage('')
      if (password.current) password.current.value = ''
      const result = await transport.act({ route: 'register', protected: false, body: {
        username: String(data.get('username')), email: String(data.get('email')), password: String(data.get('password')),
        captcha: token, termsVersion: accepted.termsVersion, privacyVersion: accepted.privacyVersion,
      } })
      if (result === 'accepted') { onRequested(); return }
      reset()
      setMessage(result === 'unavailable' ? outage : 'Unable to create the account. Check your details and try again.')
    })
  }

  return <form onSubmit={submit}>
    {message && <StatusMessage priority="error">{message}</StatusMessage>}
    <UsernameField />
    <label>Email<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
    <div className="account-field">
      <label htmlFor="new-password">Password</label>
      <input id="new-password" ref={password} name="password" type="password" autoComplete="new-password" required minLength={15} maxLength={256}
        aria-describedby="password-rule" />
      <small id="password-rule">At least 15 characters.</small>
    </div>
    <Consent to={accepted} />
    <div ref={element} />
    {error && <>
      <StatusMessage priority="error">The check is unavailable.</StatusMessage>
      <Button variant="secondary" onClick={reset}>Retry the check</Button>
    </>}
    <Button type="submit" className="account-wide" pending={busy} unavailable={!token}>Create account</Button>
  </form>
}

/** The last step for a new Google player. Google already supplied the email address. */
export function GoogleRegistration({ transport, onSettled }: {
  transport: AccountTransport
  /** Ask Core how things stand and show it. `retry` says that this form can still be sent again. */
  onSettled(accepted: boolean): Promise<'retry' | 'done' | 'unavailable'>
}) {
  const [message, setMessage] = useState('')
  const { busy, run } = useTask()
  if (!policies) return <StatusMessage priority="error">This build cannot create accounts.</StatusMessage>
  const accepted = policies

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const username = String(new FormData(event.currentTarget).get('username'))
    void run(async () => {
      setMessage('')
      const result = await transport.act({ route: 'complete-registration', protected: false,
        body: { username, termsVersion: accepted.termsVersion, privacyVersion: accepted.privacyVersion } })
      // After an outage nobody knows whether the account exists, so Core has the last word here too.
      const next = await onSettled(result === 'accepted')
      if (next === 'done') return
      setMessage(result === 'unavailable' || next === 'unavailable' ? outage :
        'Unable to create this account. Try another username. If you already have an account, sign in to it and link Google there.')
    })
  }

  return <form onSubmit={submit}>
    <p>Google confirmed your identity. Choose a username to finish.</p>
    {message && <StatusMessage priority="error">{message}</StatusMessage>}
    <UsernameField />
    <Consent to={accepted} />
    <Button type="submit" className="account-wide" pending={busy}>Create account</Button>
  </form>
}
