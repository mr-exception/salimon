import { MenuLayout } from '../menu/MenuLayout.tsx'
import { usePageFocus } from '../menu/usePageFocus.ts'
import { usePlayerPreferences } from '../PlayerSettings.tsx'
import { useWorldGraphics } from '../rendering/WorldGraphicsSettings.tsx'
import { Authentication } from './Authentication.tsx'
import { AccountPage } from './AccountPage.tsx'
import { useAccount } from './useAccount.ts'

/** The private page for checking accounts without the game. */
export default function AccountPreview({ origin }: { origin: string }) {
  const account = useAccount(origin, 'account-preview')
  const heading = usePageFocus(account.place)
  const { session } = account
  return <MenuLayout background={session && (session.kind === 'account' ? 'account-settings' : 'authentication')} graphics={useWorldGraphics()} player={usePlayerPreferences()}>
    <p className="ui-eyebrow">Account preview</p>
    {session?.kind === 'account' ? <AccountPage account={account} details={session.account} headingRef={heading} /> : <Authentication account={account} headingRef={heading} />}
  </MenuLayout>
}
