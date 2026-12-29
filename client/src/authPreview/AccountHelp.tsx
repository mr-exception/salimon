import { AnonymousRequest, email, emailMessage, password, value, type Action } from './ActionForm.tsx'
import type { AccountTransport } from './session.ts'

const passwordReset: Action = { label: 'Request password reset', fields: [email], accepted: emailMessage,
  make: fields => ({ route: 'forgot-password', body: { email: value(fields, 'email') }, protected: false }) }

export const resendVerification: Action = { label: 'Resend verification email', fields: [email], accepted: emailMessage,
  make: fields => ({ route: 'resend-verification', body: { email: value(fields, 'email') }, protected: false }) }

/** Everything else that a player can ask for without signing in. */
const requests: readonly { title: string; text: string; action: Action }[] = [
  { title: 'Verify your email', text: 'Get a new verification email for an account that is not verified yet.', action: resendVerification },
  { title: 'Correct your email address', text: 'Change a mistyped address before it is verified.',
    action: { label: 'Correct unverified email', fields: [email, { ...email, name: 'newEmail', label: 'New email' }, password], accepted: emailMessage,
      make: fields => ({ route: 'correct-unverified-email', protected: false,
        body: { email: value(fields, 'email'), newEmail: value(fields, 'newEmail'), password: value(fields, 'password') } }) } },
  { title: 'Reactivate your account', text: 'Ask for an account back that you deleted.',
    action: { label: 'Request account reactivation', fields: [{ name: 'identifier', label: 'Username or email' }], accepted: emailMessage,
      make: fields => ({ route: 'request-reactivation', body: { identifier: value(fields, 'identifier') }, protected: false }) } },
]

export function PasswordReset({ transport }: { transport: AccountTransport }) {
  return <>
    <p>Enter the email address of your account.</p>
    <AnonymousRequest action={passwordReset} transport={transport} />
  </>
}

export function AccountHelp({ transport }: { transport: AccountTransport }) {
  return <div className="account-help">{requests.map(({ title, text, action }) => <details key={title} name="account-help">
    <summary>{title}</summary>
    <p>{text}</p>
    <AnonymousRequest action={action} transport={transport} />
  </details>)}</div>
}
