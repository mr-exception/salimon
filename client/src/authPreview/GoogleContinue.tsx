import { useEffect, useState } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import type { GoogleEntry } from './googleReturn.ts'
import type { AccountTransport } from './session.ts'
import { turnstileSiteKey, useTurnstile } from './turnstile.ts'
import { useTask } from './useTask.ts'

/** Signs in or registers with Google in this tab. Core decides which of the two it is. */
export function GoogleContinue({ transport, entry }: { transport: AccountTransport; entry: GoogleEntry }) {
  const [leaving, setLeaving] = useState(false)
  const [challenged, setChallenged] = useState(false)
  const [message, setMessage] = useState('')
  const { busy, run } = useTask()
  const { element, token, error, reset } = useTurnstile(challenged ? 'oidc' : undefined)

  const start = (captcha: string) => run(async () => {
    setMessage('')
    const result = await transport.beginGoogle(entry, captcha)
    if (result.startsWith('https://')) {
      setLeaving(true)
      location.assign(result)
      return
    }
    // Core does not say that it wants a check, so a first refusal asks for one and then goes on by itself.
    if (result === 'rejected' && !captcha && turnstileSiteKey) { setChallenged(true); return }
    stopCheck()
    setMessage(result === 'unavailable' ? 'The account service is unavailable. Try again.' :
      'Google sign-in is not possible right now. Try again later.')
  })
  function stopCheck() {
    setChallenged(false)
    reset()
  }

  useEffect(() => { if (challenged && token) void start(token) }, [challenged, token])
  useEffect(() => {
    // The browser's back button can bring this page back as it was when it left for Google.
    const restored = (event: PageTransitionEvent) => { if (event.persisted) { setLeaving(false); stopCheck() } }
    addEventListener('pageshow', restored)
    return () => removeEventListener('pageshow', restored)
  }, [])

  return <div className="account-google">
    <Button variant="secondary" className="account-wide" pending={busy || leaving} unavailable={challenged} onClick={() => { void start('') }}>Continue with Google</Button>
    {leaving && <StatusMessage>Opening Google…</StatusMessage>}
    {challenged && !leaving && <>
      <p>Complete the check to continue with Google.</p>
      <div ref={element} />
      {error && <StatusMessage priority="error">The check is unavailable.</StatusMessage>}
      <div className="account-preview__actions">
        {error && <Button onClick={reset}>Retry the check</Button>}
        <Button variant="secondary" onClick={stopCheck}>Cancel</Button>
      </div>
    </>}
    {message && <StatusMessage priority="error">{message}</StatusMessage>}
  </div>
}
