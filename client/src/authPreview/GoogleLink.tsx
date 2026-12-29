import { useState } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import type { AccountTransport, ActionResult } from './session.ts'
import { turnstileSiteKey, useTurnstile } from './turnstile.ts'
import { useTask } from './useTask.ts'

/** Adds Google to the signed-in account or removes it. Core links only a verified account, asks for a recent sign-in, and Google opens in its own tab. */
export function GoogleLink({ transport, canLink, onAnonymous }: { transport: AccountTransport; canLink: boolean; onAnonymous(message: string): void }) {
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState(false)
  const [authorization, setAuthorization] = useState('')
  const { busy, run } = useTask()
  const { element, error, token, reset } = useTurnstile(open ? 'oidc' : undefined)

  function report(result: ActionResult, accepted: string) {
    if (result === 'anonymous') { onAnonymous('Your session has ended. Sign in again.'); return }
    setFailed(result !== 'accepted')
    setMessage(result === 'accepted' ? accepted : result === 'unavailable' ?
      'The account service is unavailable. Try again.' : 'Unable to complete the request. Sign in again, then start again.')
  }
  function restart() {
    reset(); setAuthorization(''); setMessage(''); setOpen(true)
  }
  const authorize = () => run(async () => {
    setMessage('')
    const result = await transport.beginGoogle('link', token)
    if (result.startsWith('https://')) setAuthorization(result)
    else report(result as ActionResult, '')
    reset()
  })
  const confirm = () => run(async () =>
    report(await transport.act({ route: 'google/link/complete', protected: true, body: {} }), 'Google linked.'))
  const unlink = () => run(async () => report(await transport.unlinkGoogle(), 'Google unlinked.'))

  return <section className="account-preview__management" aria-label="Google">
    <div className="account-preview__actions">
      {canLink && <Button pending={busy} onClick={restart}>Link Google</Button>}
      <Button variant="secondary" pending={busy} onClick={() => { void unlink() }}>Unlink Google</Button>
    </div>
    {open && <>
      {turnstileSiteKey && <div ref={element} />}
      {!authorization && <Button pending={busy} onClick={() => { void authorize() }}>Start Google authorization</Button>}
      {authorization && <>
        <a className="ui-button" href={authorization} target="_blank" rel="noopener noreferrer">Open Google in a new tab</a>
        <p>After Google returns an outcome, return here to confirm the link. If authorization failed, start again.</p>
        <div className="account-preview__actions">
          <Button pending={busy} onClick={() => { void confirm() }}>Confirm Google link</Button>
          <Button variant="secondary" pending={busy} onClick={restart}>Start again</Button>
        </div>
      </>}
    </>}
    {error && <StatusMessage priority="error">Verification unavailable. Start again.</StatusMessage>}
    {message && <StatusMessage priority={failed ? 'error' : 'status'}>{message}</StatusMessage>}
  </section>
}
