import { useState, type FormEvent } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { useTask } from './useTask.ts'
import type { AccountAction, AccountTransport, ActionResult, ListedSession } from './session.ts'

type Field = { name: string; label: string; type?: 'email' | 'password' | 'checkbox' }
interface Action {
  readonly label: string
  readonly fields: readonly Field[]
  make(fields: FormData): AccountAction
  readonly signsOut?: boolean
  readonly accepted?: string
}

const value = (fields: FormData, name: string) => String(fields.get(name) ?? '')
const email = { name: 'email', label: 'Email', type: 'email' } as const
const password = { name: 'password', label: 'Password', type: 'password' } as const
const emailMessage = 'If the request can be completed, further instructions will be sent.'

const passwordReset: Action = { label: 'Request password reset', fields: [email], accepted: emailMessage,
  make: fields => ({ route: 'forgot-password', body: { email: value(fields, 'email') }, protected: false }) }
const anonymousActions: Action[] = [
  { label: 'Resend verification email', fields: [email], accepted: emailMessage,
    make: fields => ({ route: 'resend-verification', body: { email: value(fields, 'email') }, protected: false }) },
  { label: 'Correct unverified email', fields: [email, { ...email, name: 'newEmail', label: 'New email' }, password],
    accepted: emailMessage,
    make: fields => ({ route: 'correct-unverified-email', protected: false,
      body: { email: value(fields, 'email'), newEmail: value(fields, 'newEmail'), password: value(fields, 'password') } }) },
  { label: 'Request account reactivation', fields: [{ name: 'identifier', label: 'Username or email' }], accepted: emailMessage,
    make: fields => ({ route: 'request-reactivation', body: { identifier: value(fields, 'identifier') }, protected: false }) },
]
const authenticatedActions: Action[] = [
  { label: 'Request email change', fields: [{ ...email, label: 'New email' }], accepted: emailMessage,
    make: fields => ({ route: 'request-email-change', body: { email: value(fields, 'email') }, protected: true }) },
  { label: 'Set password', fields: [{ ...password, label: 'New password' }],
    make: fields => ({ route: 'set-password', body: { password: value(fields, 'password') }, protected: true }) },
  { label: 'Change password', fields: [{ ...password, name: 'oldPassword', label: 'Current password' },
    { ...password, label: 'New password' }],
    make: fields => ({ route: 'change-password', body: { oldPassword: value(fields, 'oldPassword'),
      password: value(fields, 'password') }, protected: true }) },
  { label: 'Sign out all sessions', fields: [], signsOut: true,
    make: () => ({ route: 'logout-all', body: {}, protected: true }) },
  { label: 'Delete account', fields: [{ name: 'confirm', label: 'I confirm account deletion', type: 'checkbox' }], signsOut: true,
    make: () => ({ route: 'delete-account', body: { confirm: true }, protected: true }) },
]

const failure = (result: ActionResult) => result === 'rejected' ?
  'Unable to complete the request. Check your information or sign in again.' : 'The account service is unavailable. Try again.'

function ActionForm({ action, busy, onSubmit }: {
  action: Action; busy: boolean; onSubmit(event: FormEvent<HTMLFormElement>, action: Action): void
}) {
  return <form onSubmit={event => onSubmit(event, action)}>
    {action.fields.map(field => <label key={field.name} className={field.type === 'checkbox' ? 'account-consent' : undefined}>
      {field.type !== 'checkbox' && field.label}<input name={field.name}
        type={field.type ?? 'text'} required maxLength={field.type === 'password' ? 256 : 254}
        autoComplete={field.type === 'password' ? field.name === 'oldPassword' ? 'current-password' : 'new-password' : undefined} />
      {field.type === 'checkbox' && <span>{field.label}</span>}</label>)}
    <button className="ui-button" disabled={busy}>{action.label}</button>
  </form>
}

/** The one action that the sign-in screen offers directly. */
export function PasswordReset({ transport }: { transport: AccountTransport }) {
  const [status, setStatus] = useState('')
  const { busy, run } = useTask()
  function submit(event: FormEvent<HTMLFormElement>, action: Action) {
    event.preventDefault()
    const request = action.make(new FormData(event.currentTarget))
    void run(async () => {
      setStatus('')
      const result = await transport.act(request)
      setStatus(result === 'accepted' ? emailMessage : failure(result))
    })
  }
  return <>
    <p>Enter the email address of your account.</p>
    <ActionForm action={passwordReset} busy={busy} onSubmit={submit} />
    {status && <StatusMessage>{status}</StatusMessage>}
  </>
}

export function AccountActions({ transport, authenticated, onAnonymous }: {
  transport: AccountTransport; authenticated: boolean; onAnonymous(): void
}) {
  const actions = authenticated ? authenticatedActions : anonymousActions
  const [index, setIndex] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [sessions, setSessions] = useState<readonly ListedSession[]>([])
  const action = index === '' ? undefined : actions[Number(index)]

  function report(result: ActionResult, accepted = 'Request completed.') {
    if (result === 'anonymous') onAnonymous()
    else setStatus(result === 'accepted' ? accepted : failure(result))
  }

  async function submit(event: FormEvent<HTMLFormElement>, selected: Action) {
    event.preventDefault()
    const form = event.currentTarget
    const request = selected.make(new FormData(form))
    form.reset()
    setBusy(true)
    const result = await transport.act(request)
    if (result === 'accepted' && selected.signsOut) onAnonymous()
    else report(result, selected.accepted)
    setBusy(false)
  }

  async function refreshSessions() {
    setBusy(true)
    const result = await transport.listSessions()
    if (typeof result === 'string') report(result)
    else setSessions(result)
    setBusy(false)
  }

  async function revoke(row: ListedSession) {
    setBusy(true)
    const result = await transport.revoke(row.id)
    if (result === 'accepted' && row.current) onAnonymous()
    else {
      report(result)
      if (result === 'accepted') await refreshSessions()
    }
    setBusy(false)
  }

  return <section className="account-preview__management" aria-label="Account actions">
    {authenticated && <div>
      <button className="ui-button ui-button--secondary" disabled={busy} onClick={() => { void refreshSessions() }}>View sessions</button>
      {!!sessions.length && <ul>{sessions.map(row => <li key={row.id}>
        <time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>{row.current ? ' (current)' : ' '}
        <button className="ui-button ui-button--secondary" disabled={busy} onClick={() => { void revoke(row) }}>
          {row.current ? 'Revoke current session' : 'Revoke session'}
        </button>
      </li>)}</ul>}
    </div>}
    <label>Account action<select value={index} disabled={busy} onChange={e => { setIndex(e.target.value); setStatus('') }}>
      <option value="">Choose an action</option>
      {actions.map((entry, i) => <option key={entry.label} value={i}>{entry.label}</option>)}
    </select></label>
    {action && <ActionForm key={action.label} action={action} busy={busy} onSubmit={(event, selected) => { void submit(event, selected) }} />}
    {status && <StatusMessage>{status}</StatusMessage>}
  </section>
}
