import type { ReactNode, Ref } from 'react'
import { resendVerification } from '../authPreview/AccountHelp.tsx'
import { AccountRequest } from '../authPreview/ActionForm.tsx'
import type { PreviewAccount } from '../authPreview/session.ts'
import type { AccountState } from '../authPreview/useAccount.ts'
import { MenuNav } from '../menu/MenuLayout.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import { Button } from '../ui/primitives.tsx'
import { menuText, onlineText } from '../ui/interfaceText.ts'
import '../authPreview/accountPreview.css'
import './lobby.css'

/** The main menu of a signed-in player. It shows only what Core says about the account. */
export function Lobby({ account, details, headingRef, returnedFrom, onPlay, onAccount, children }: {
  account: AccountState
  details: PreviewAccount
  headingRef: Ref<HTMLHeadingElement>
  /** The page that the player just closed. Its entry takes the focus. */
  returnedFrom?: string
  onPlay(): void
  onAccount(): void
  /** The entries that a player without a session has as well. */
  children: ReactNode
}) {
  const { checking } = account
  return <section className="lobby" aria-labelledby="lobby-heading">
    <p className="ui-eyebrow">{onlineText.signedInAs}</p>
    <h2 id="lobby-heading" className="menu-name" ref={headingRef} tabIndex={-1}>{details.username}</h2>
    {details.gameplayAccess && !details.emailVerified && <p>{onlineText.verifyUntil} <Moment at={details.verificationDeadline} />.</p>}
    {!details.gameplayAccess && <div className="ui-panel account-preview__panel lobby__blocked">
      <StatusMessage>{onlineText.notEligible}</StatusMessage>
      <p>{onlineText.verifyExpired} <Moment at={details.verificationDeadline} />. {onlineText.verifyNext}</p>
      <Button pending={checking} onClick={() => { void account.recheck() }}>{onlineText.checkAgain}</Button>
      <details>
        <summary>{onlineText.resend}</summary>
        <AccountRequest action={resendVerification} transport={account.transport} />
      </details>
    </div>}
    <MenuNav label={menuText.title}>
      {details.gameplayAccess && <Button className="lobby__enter" pending={checking} onClick={onPlay}>{onlineText.enter}</Button>}
      <Button variant="secondary" autoFocus={returnedFrom === 'account'} onClick={onAccount}>{onlineText.account}</Button>
      {children}
      <Button variant="secondary" pending={checking} onClick={() => { void account.signOut() }}>{onlineText.signOut}</Button>
    </MenuNav>
  </section>
}

const Moment = ({ at }: { at: string }) => <time dateTime={at}>{new Date(at).toLocaleString()}</time>
