import { MenuSection } from '../menu/MenuLayout.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import { AccountActions } from './AccountActions.tsx'
import { GoogleLink } from './GoogleLink.tsx'
import type { AccountState } from './useAccount.ts'
import './accountPreview.css'

/** The signed-in account. `onPlay` adds a way into the online world for an eligible account. */
export function SignedInAccount({ account, onPlay }: { account: AccountState; onPlay?: () => void }) {
  const { session, transport, checking, signedOut } = account
  if (session?.kind !== 'account') return null
  const { username, gameplayAccess, emailVerified, verificationDeadline } = session.account
  return <MenuSection title={username} headingRef={account.heading} className="account-preview__panel">
    <StatusMessage>{gameplayAccess ? 'Your account is eligible for gameplay.' : 'Gameplay access is unavailable for this account.'}</StatusMessage>
    {!emailVerified && <p>Verify your email. The verification grace period ends <time dateTime={verificationDeadline}>{new Date(verificationDeadline).toLocaleString()}</time>.</p>}
    <div className="account-preview__actions">
      {onPlay && gameplayAccess && <Button pending={checking} onClick={onPlay}>Enter the world</Button>}
      <Button variant="secondary" pending={checking} onClick={() => { void account.recheck() }}>Check session</Button>
      <Button variant="secondary" pending={checking} onClick={() => { void account.signOut() }}>Sign out</Button>
    </div>
    <details className="account-manage">
      <summary>Manage account</summary>
      <GoogleLink transport={transport} onAnonymous={signedOut} />
      <AccountActions transport={transport} onAnonymous={signedOut} />
    </details>
  </MenuSection>
}
