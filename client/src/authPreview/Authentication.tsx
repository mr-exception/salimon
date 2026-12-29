import type { Ref } from 'react'
import { MenuSection } from '../menu/MenuLayout.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import { AccountHelp, PasswordReset } from './AccountHelp.tsx'
import { GoogleContinue } from './GoogleContinue.tsx'
import { canRegister, GoogleRegistration, Registration } from './Registration.tsx'
import { SignIn } from './SignIn.tsx'
import type { AccountState, AuthenticationScreen } from './useAccount.ts'
import './accountPreview.css'

const headings: Readonly<Record<AuthenticationScreen, string>> = {
  'sign-in': 'Sign in', register: 'Create account', 'google-registration': 'Finish your account',
  'password-reset': 'Reset your password', help: 'Account help',
}

/** Everything before a session: asking Core, sign-in, registration and recovery. It holds nothing of a signed-in account. */
export function Authentication({ account, headingRef }: { account: AccountState; headingRef: Ref<HTMLHeadingElement> }) {
  const { session, screen, notice, transport, entry, open } = account
  if (session?.kind === 'account') return null
  const section = 'account-preview__panel account-authentication'
  if (session?.kind !== 'anonymous') return <MenuSection title="Account" headingRef={headingRef} className={section}>
    {!session ? <StatusMessage>Checking session…</StatusMessage> : <>
      <StatusMessage>The account service is unavailable.</StatusMessage>
      <Button pending={account.checking} onClick={() => { void account.recheck() }}>Try again</Button>
    </>}
  </MenuSection>
  // A new key per screen drops everything that was typed on the one before.
  return <MenuSection key={screen} title={headings[screen]} headingRef={headingRef} className={section}>
    {notice && <StatusMessage priority={notice.error ? 'error' : 'status'}>{notice.text}</StatusMessage>}
    {screen === 'sign-in' && <SignIn transport={transport} onSession={account.signedIn}
      onForgotten={() => open('password-reset')} onHelp={() => open('help')} />}
    {screen === 'register' && <Registration transport={transport} onRequested={() => open('sign-in',
      { text: 'If registration can be completed, check your email for further instructions.' })} />}
    {screen === 'google-registration' && <GoogleRegistration transport={transport} onSettled={account.finishGoogle} />}
    {screen === 'password-reset' && <PasswordReset transport={transport} />}
    {screen === 'help' && <AccountHelp transport={transport} />}
    {(screen === 'sign-in' || screen === 'register') && <>
      <p className="account-or"><span>or</span></p>
      <GoogleContinue transport={transport} entry={entry} />
    </>}
    <div className="account-other">
      {screen === 'sign-in' ? canRegister && <p>New to Salimon? <button type="button" className="account-link" onClick={() => open('register')}>Create account</button></p>
        : <button type="button" className="account-link" onClick={() => open('sign-in')}>
          {screen === 'google-registration' ? 'Cancel and return to sign in' : 'Back to sign in'}</button>}
    </div>
  </MenuSection>
}
