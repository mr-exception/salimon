import { MenuLayout } from '../menu/MenuLayout.tsx'
import { usePageFocus } from '../menu/usePageFocus.ts'
import { usePlayerPreferences } from '../PlayerSettings.tsx'
import { useWorldGraphics } from '../rendering/WorldGraphicsSettings.tsx'
import { Authentication } from './Authentication.tsx'
import { SignedInAccount } from './SignedInAccount.tsx'
import { useAccount } from './useAccount.ts'

/** The private page for checking accounts without the game. */
export default function AccountPreview({ origin }: { origin: string }) {
  const account = useAccount(origin, 'account-preview')
  const heading = usePageFocus(account.place)
  const signedIn = account.session?.kind === 'account'
  return <MenuLayout background={account.session && (signedIn ? 'account-settings' : 'authentication')} graphics={useWorldGraphics()} player={usePlayerPreferences()}>
    <p className="ui-eyebrow">Account preview</p>
    {signedIn ? <SignedInAccount account={account} headingRef={heading} /> : <Authentication account={account} headingRef={heading} />}
  </MenuLayout>
}
