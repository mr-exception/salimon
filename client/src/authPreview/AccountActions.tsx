import { useState, type FormEvent } from 'react'
import { StatusMessage } from '../ui/Feedback.tsx'
import { ActionForm, email, emailMessage, failure, password, value, type Action } from './ActionForm.tsx'
import type { AccountTransport, ActionResult, ListedSession } from './session.ts'

const actions: Action[] = [
  { label: 'Request email change', fields: [{ ...email, label: 'New email' }], accepted: emailMessage,
    make: fields => ({ route: 'request-email-change', body: { email: value(fields, 'email') }, protected: true }) },
  { label: 'Set password', fields: [{ ...password, label: 'New password', autoComplete: 'new-password' }],
    make: fields => ({ route: 'set-password', body: { password: value(fields, 'password') }, protected: true }) },
  { label: 'Change password', fields: [{ ...password, name: 'oldPassword', label: 'Current password' },
    { ...password, label: 'New password', autoComplete: 'new-password' }],
    make: fields => ({ route: 'change-password', body: { oldPassword: value(fields, 'oldPassword'),
      password: value(fields, 'password') }, protected: true }) },
  { label: 'Sign out all sessions', fields: [], signsOut: true,
    make: () => ({ route: 'logout-all', body: {}, protected: true }) },
  { label: 'Delete account', fields: [{ name: 'confirm', label: 'I confirm account deletion', type: 'checkbox' }], signsOut: true,
    make: () => ({ route: 'delete-account', body: { confirm: true }, protected: true }) },
]

export function AccountActions({ transport, onAnonymous }: { transport: AccountTransport; onAnonymous(): void }) {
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
    <div>
      <button className="ui-button ui-button--secondary" disabled={busy} onClick={() => { void refreshSessions() }}>View sessions</button>
      {!!sessions.length && <ul>{sessions.map(row => <li key={row.id}>
        <time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>{row.current ? ' (current)' : ' '}
        <button className="ui-button ui-button--secondary" disabled={busy} onClick={() => { void revoke(row) }}>
          {row.current ? 'Revoke current session' : 'Revoke session'}
        </button>
      </li>)}</ul>}
    </div>
    <label>Account action<select value={index} disabled={busy} onChange={e => { setIndex(e.target.value); setStatus('') }}>
      <option value="">Choose an action</option>
      {actions.map((entry, i) => <option key={entry.label} value={i}>{entry.label}</option>)}
    </select></label>
    {action && <ActionForm key={action.label} action={action} busy={busy} onSubmit={(event, selected) => { void submit(event, selected) }} />}
    {status && <StatusMessage>{status}</StatusMessage>}
  </section>
}
