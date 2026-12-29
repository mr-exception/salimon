import { useId, useState, type FormEvent } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import type { AccountAction, AccountTransport, ActionResult } from './session.ts'
import { useTask } from './useTask.ts'

type Field = { name: string; label: string; type?: 'email' | 'password' | 'checkbox'; autoComplete?: 'email' | 'current-password' | 'new-password' }
export interface Action {
  readonly label: string
  readonly fields: readonly Field[]
  make(fields: FormData): AccountAction
  /** The request ends the session. What the sign-in page says then. */
  readonly signsOut?: string
  readonly danger?: boolean
  readonly accepted?: string
}

export const value = (fields: FormData, name: string) => String(fields.get(name) ?? '')
export const email = { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' } as const
export const password = { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' } as const
/** Core never says whether an address belongs to an account. */
export const emailMessage = 'If the request can be completed, further instructions will be sent.'

export const failure = (result: ActionResult) => result === 'rejected' ?
  'Unable to complete the request. Check your information or sign in again.' : 'The account service is unavailable. Try again.'

function ActionField({ field }: { field: Field }) {
  const id = useId()
  if (field.type === 'checkbox') return <label className="account-consent"><input name={field.name} type="checkbox" required /><span>{field.label}</span></label>
  const fresh = field.autoComplete === 'new-password'
  return <div className="account-field">
    <label htmlFor={id}>{field.label}</label>
    <input id={id} name={field.name} type={field.type ?? 'text'} required minLength={fresh ? 15 : undefined} maxLength={field.type === 'password' ? 256 : 254}
      autoComplete={field.autoComplete} aria-describedby={fresh ? id + '-rule' : undefined} />
    {fresh && <small id={id + '-rule'}>At least 15 characters.</small>}
  </div>
}

/**
 * One request to Core with its fields. The answer stays below, a password is never kept, and a finished form is empty.
 * Without a session any more, `onAnonymous` says what happened.
 */
export function AccountRequest({ action, transport, onAnonymous }: {
  action: Action; transport: AccountTransport; onAnonymous?: (message: string) => void
}) {
  const [result, setResult] = useState<ActionResult>()
  const { busy, run } = useTask()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const request = action.make(new FormData(form))
    for (const input of form.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = ''
    void run(async () => {
      setResult(undefined)
      const answer = await transport.act(request)
      if (onAnonymous && (answer === 'anonymous' || answer === 'accepted' && action.signsOut)) {
        onAnonymous(answer === 'accepted' && action.signsOut || 'Your session has ended. Sign in again.')
        return
      }
      if (answer === 'accepted') form.reset()
      setResult(answer)
    })
  }
  return <>
    <form onSubmit={submit}>
      {action.fields.map(field => <ActionField key={field.name} field={field} />)}
      <Button type="submit" variant={action.danger ? 'danger' : 'primary'} pending={busy}>{action.label}</Button>
    </form>
    {result && <StatusMessage priority={result === 'accepted' ? 'status' : 'error'}>{result === 'accepted' ? action.accepted ?? 'Request completed.' : failure(result)}</StatusMessage>}
  </>
}
