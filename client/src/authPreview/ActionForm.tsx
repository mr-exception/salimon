import { useState, type FormEvent } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import type { AccountAction, AccountTransport, ActionResult } from './session.ts'
import { useTask } from './useTask.ts'

type Field = { name: string; label: string; type?: 'email' | 'password' | 'checkbox'; autoComplete?: 'email' | 'current-password' | 'new-password' }
export interface Action {
  readonly label: string
  readonly fields: readonly Field[]
  make(fields: FormData): AccountAction
  readonly signsOut?: boolean
  readonly accepted?: string
}

export const value = (fields: FormData, name: string) => String(fields.get(name) ?? '')
export const email = { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' } as const
export const password = { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' } as const
/** Core never says whether an address belongs to an account. */
export const emailMessage = 'If the request can be completed, further instructions will be sent.'

export const failure = (result: ActionResult) => result === 'rejected' ?
  'Unable to complete the request. Check your information or sign in again.' : 'The account service is unavailable. Try again.'

export function ActionForm({ action, busy, onSubmit }: {
  action: Action; busy: boolean; onSubmit(event: FormEvent<HTMLFormElement>, action: Action): void
}) {
  return <form onSubmit={event => onSubmit(event, action)}>
    {action.fields.map(field => <label key={field.name} className={field.type === 'checkbox' ? 'account-consent' : undefined}>
      {field.type !== 'checkbox' && field.label}<input name={field.name}
        type={field.type ?? 'text'} required maxLength={field.type === 'password' ? 256 : 254}
        autoComplete={field.autoComplete} />
      {field.type === 'checkbox' && <span>{field.label}</span>}</label>)}
    <Button type="submit" pending={busy}>{action.label}</Button>
  </form>
}

/** A request that needs no session. Its answer stays below the form, and a password is never kept. */
export function AnonymousRequest({ action, transport }: { action: Action; transport: AccountTransport }) {
  const [result, setResult] = useState<ActionResult>()
  const { busy, run } = useTask()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const request = action.make(new FormData(event.currentTarget))
    for (const input of event.currentTarget.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = ''
    void run(async () => {
      setResult(undefined)
      setResult(await transport.act(request))
    })
  }
  return <>
    <ActionForm action={action} busy={busy} onSubmit={submit} />
    {result && <StatusMessage priority={result === 'accepted' ? 'status' : 'error'}>{result === 'accepted' ? action.accepted ?? 'Request completed.' : failure(result)}</StatusMessage>}
  </>
}
