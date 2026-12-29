import { useState, type Ref } from 'react'
import { MenuSections } from '../menu/MenuSections.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button, Dialog } from '../ui/primitives.tsx'
import { onlineText } from '../ui/interfaceText.ts'
import { resendVerification } from './AccountHelp.tsx'
import { AccountRequest, email, emailMessage, failure, password, value, type Action } from './ActionForm.tsx'
import { GoogleLink } from './GoogleLink.tsx'
import type { ListedSession, PreviewAccount } from './session.ts'
import type { AccountState } from './useAccount.ts'
import { useTask } from './useTask.ts'
import './accountPreview.css'

const newPassword = { ...password, label: 'New password', autoComplete: 'new-password' } as const
const changeEmail: Action = { label: 'Request email change', fields: [{ ...email, label: 'New email' }], accepted: emailMessage,
  make: fields => ({ route: 'request-email-change', body: { email: value(fields, 'email') }, protected: true }) }
const changePassword: Action = { label: 'Change password', fields: [{ ...password, name: 'oldPassword', label: 'Current password' }, newPassword],
  accepted: 'Your password is changed. Your other sessions are signed out.',
  make: fields => ({ route: 'change-password', body: { oldPassword: value(fields, 'oldPassword'), password: value(fields, 'password') }, protected: true }) }
const setPassword: Action = { label: 'Set password', fields: [newPassword], accepted: 'Your password is set. You can sign in with it.',
  make: fields => ({ route: 'set-password', body: { password: value(fields, 'password') }, protected: true }) }
const signOutAll: Action = { label: 'Sign out all sessions', fields: [], signsOut: 'You are signed out everywhere.',
  make: () => ({ route: 'logout-all', body: {}, protected: true }) }
const deleteAccount = (verified: boolean): Action => ({ label: 'Delete account', danger: true, fields: [{ name: 'confirm', label: 'I confirm account deletion', type: 'checkbox' }],
  signsOut: verified ? 'Your account is deleted. For 28 days you can ask for it back under Other account help.' : 'Your account is deleted.',
  make: () => ({ route: 'delete-account', body: { confirm: true }, protected: true }) })

/** The account of a signed-in player, in parts. It shows only what Core says and offers only what Core can do. */
export function AccountPage({ account, details, headingRef, onBack }: {
  account: AccountState; details: PreviewAccount; headingRef: Ref<HTMLHeadingElement>; onBack?: () => void
}) {
  const { transport, signedOut } = account
  const request = (action: Action) => <AccountRequest action={action} transport={transport} onAnonymous={signedOut} />
  return <>
    <div className="menu-bar">
      {onBack && <Button variant="secondary" onClick={onBack}>{onlineText.backToMenu}</Button>}
      <Button variant="secondary" pending={account.checking} onClick={() => { void account.signOut() }}>{onlineText.signOut}</Button>
    </div>
    <p className="ui-eyebrow">{onlineText.account}</p>
    <h2 className="menu-title menu-name" ref={headingRef} tabIndex={-1}>{details.username}</h2>
    <MenuSections label="Account" sections={[
      { id: 'profile', title: 'Profile', content: <div className="account-preview__panel account-parts">
        <Profile account={account} details={details} />
        {!details.emailVerified && <div><h4>Get the verification email again</h4>{request(resendVerification)}</div>}
        <div><h4>Change your email</h4><p>The new address counts once you open the link that we send to it. Then your other sessions are signed out.</p><Recent />{request(changeEmail)}</div>
      </div> },
      { id: 'security', title: 'Security', content: <div className="account-preview__panel account-parts">
        <div><h4>Change your password</h4>{request(changePassword)}</div>
        <details><summary>Set a first password</summary><p>For an account that was created with Google and has no password yet. Do it within 10 minutes after you sign in with Google.</p>{request(setPassword)}</details>
        <Sessions account={account} />
        <div><h4>Sign out everywhere</h4><p>Ends every session of this account, also this one.</p>{request(signOutAll)}</div>
      </div> },
      { id: 'connected', title: 'Connected accounts', content: <div className="account-preview__panel account-parts">
        <div><h4>Google</h4>
          {!details.emailVerified && <p><strong>Verify your email before you link Google.</strong></p>}
          <p>With a linked Google account you can also sign in with Google. This page cannot show whether one is linked.</p>
          <p>Unlinking ends the sessions that you started with Google. It is refused if you have no other way to sign in.</p>
          <Recent />
          <GoogleLink transport={transport} canLink={details.emailVerified} onAnonymous={signedOut} /></div>
      </div> },
      { id: 'delete', title: 'Delete account', content: <Deletion details={details}>{request(deleteAccount(details.emailVerified))}</Deletion> },
    ]} />
  </>
}

/** Core refuses these requests later than that, and says it only in general words. */
const Recent = () => <p><small>This works for 10 minutes after a sign-in. Later, sign out and in again first.</small></p>

const Deadline = ({ of: { verificationDeadline } }: { of: PreviewAccount }) =>
  <time dateTime={verificationDeadline}>{new Date(verificationDeadline).toLocaleString()}</time>

function Profile({ account, details }: { account: AccountState; details: PreviewAccount }) {
  return <div>
    <dl className="account-facts">
      <dt>Username</dt><dd>{details.username}<small>It cannot be changed.</small></dd>
      <dt>Email</dt><dd>{details.emailVerified ? 'Verified' : <>Not verified<small>{details.gameplayAccess ? 'You can play without it until ' : 'The time to play without it ended on '}<Deadline of={details} />.{' '}
        {details.gameplayAccess && 'Then the account ends, and its username and email address are free again.'}</small></>}</dd>
    </dl>
    <StatusMessage>{details.gameplayAccess ? 'Your account is eligible for gameplay.' : 'Gameplay access is unavailable for this account.'}</StatusMessage>
    <Button variant="secondary" pending={account.checking} onClick={() => { void account.recheck() }}>Check session</Button>
  </div>
}

function Sessions({ account: { transport, signedOut } }: { account: AccountState }) {
  const [sessions, setSessions] = useState<readonly ListedSession[]>([])
  const [message, setMessage] = useState<{ text: string; error?: boolean }>()
  const { busy, run } = useTask()

  async function refresh() {
    const result = await transport.listSessions()
    if (result === 'anonymous') signedOut('Your session has ended. Sign in again.')
    else if (typeof result === 'string') setMessage({ text: failure(result), error: true })
    else setSessions(result)
  }
  const revoke = (row: ListedSession) => run(async () => {
    setMessage(undefined)
    const result = await transport.revoke(row.id)
    if (result === 'anonymous' || result === 'accepted' && row.current) { signedOut(row.current ? 'You are signed out.' : 'Your session has ended. Sign in again.'); return }
    setMessage(result === 'accepted' ? { text: 'The session is signed out.' } : { text: failure(result), error: true })
    if (result === 'accepted') await refresh()
  })
  return <div>
    <h4>Sessions</h4>
    <p>Each sign-in is a session of its own.</p>
    <Button variant="secondary" pending={busy} onClick={() => { void run(async () => { setMessage(undefined); await refresh() }) }}>View sessions</Button>
    {!!sessions.length && <ul className="account-sessions">{sessions.map(row => <li key={row.id}>
      <span>Signed in <time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>{row.current && ' (this session)'}</span>
      <Button variant="secondary" pending={busy} onClick={() => { void revoke(row) }}>{row.current ? 'Revoke current session' : 'Revoke session'}</Button>
    </li>)}</ul>}
    {message && <StatusMessage priority={message.error ? 'error' : 'status'}>{message.text}</StatusMessage>}
  </div>
}

function Deletion({ details, children }: { details: PreviewAccount; children: React.ReactNode }) {
  const [asking, setAsking] = useState(false)
  return <div className="account-parts">
    <div>
      <p>Your account closes at once and every session ends.</p>
      {details.emailVerified ? <p>For 28 days you can ask for it back under <strong>Other account help</strong> on the sign-in page. After that it is gone for good. Nobody can use your username again.</p>
        : <p>Your email is not verified, so you cannot ask for this account back here. Its username and email address are free again after <Deadline of={details} />.</p>}
      <Recent />
      <Button variant="danger" onClick={() => setAsking(true)}>Delete this account</Button>
    </div>
    <Dialog open={asking} title="Delete your account?" initialFocus="dismiss" dismissLabel="Keep my account" onDismiss={() => setAsking(false)}>
      {asking && <div className="account-preview__panel">
        <p>You are signed out everywhere and cannot play with this account any more.</p>
        {children}
      </div>}
    </Dialog>
  </div>
}
