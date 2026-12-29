import { useRef, useState, type FormEvent } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import type { AccountTransport, PreviewSession } from './session.ts'
import { turnstileSiteKey, useTurnstile } from './turnstile.ts'
import { useTask } from './useTask.ts'

export function SignIn({ transport, onSession, onForgotten, onHelp }: {
  transport: AccountTransport; onSession(session: PreviewSession): void; onForgotten(): void; onHelp(): void
}) {
  const [rejected, setRejected] = useState(false)
  const [verification, setVerification] = useState(false)
  const { busy, run } = useTask()
  const passwordInput = useRef<HTMLInputElement>(null)
  const { element, token, error, reset } = useTurnstile(verification ? 'login' : undefined)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (verification && !token) return
    const fields = new FormData(event.currentTarget)
    void run(async () => {
      setRejected(false)
      if (passwordInput.current) passwordInput.current.value = ''
      const next = await transport.login(String(fields.get('identifier') ?? ''), String(fields.get('password') ?? ''),
        verification ? token : undefined)
      if (next.kind !== 'anonymous') { onSession(next); return }
      if (verification) reset()
      setRejected(true)
      passwordInput.current?.focus()
    })
  }
  function cancelVerification() {
    reset()
    setVerification(false)
    if (passwordInput.current) passwordInput.current.value = ''
    passwordInput.current?.focus()
  }

  return <form onSubmit={submit}>
    {rejected && <StatusMessage priority="error">Unable to sign in. Check your credentials and try again.</StatusMessage>}
    <label>Username or email<input name="identifier" autoComplete="username" required maxLength={254} /></label>
    <label>Password<input ref={passwordInput} name="password" type="password" autoComplete="current-password" required maxLength={256} /></label>
    {verification && <>
      <p>Complete verification, then sign in.</p>
      <div ref={element} />
      {error && <>
        <StatusMessage priority="error">Verification is unavailable.</StatusMessage>
        <Button onClick={reset}>Retry verification</Button>
      </>}
      <Button variant="secondary" pending={busy} onClick={cancelVerification}>Cancel verification</Button>
    </>}
    <Button type="submit" className="account-wide" pending={busy} unavailable={verification && !token}>Sign in</Button>
    {rejected && !verification && turnstileSiteKey &&
      <Button variant="secondary" pending={busy} onClick={() => { reset(); setVerification(true) }}>Try with verification</Button>}
    <div className="account-links">
      <button type="button" className="account-link" onClick={onForgotten}>Forgot password?</button>
      <button type="button" className="account-link" onClick={onHelp}>Other account help</button>
    </div>
  </form>
}
