import { useCallback, useEffect, useState, type Ref } from 'react'
import { AccountPage } from '../authPreview/AccountPage.tsx'
import { Authentication } from '../authPreview/Authentication.tsx'
import { useAccount, type AccountState } from '../authPreview/useAccount.ts'
import { useAudioPreferences } from '../audio/ExpeditionAudio.tsx'
import { MenuLayout, MenuNav, MenuSection } from '../menu/MenuLayout.tsx'
import { usePageFocus } from '../menu/usePageFocus.ts'
import { Credits } from '../MenuScreen.tsx'
import { OnlineSettings, usePlayerPreferences } from '../PlayerSettings.tsx'
import { useWorldGraphics } from '../rendering/WorldGraphicsSettings.tsx'
import { Button } from '../ui/primitives.tsx'
import { menuText, onlineText } from '../ui/interfaceText.ts'
import { Lobby } from './Lobby.tsx'
import { OnlineWorld } from './OnlineWorld.tsx'

/** The game. Every player signs in, and Core admits them to the world. A build without a server only says so. */
export default function OnlinePlay({ origin }: { origin: string | undefined }) {
  return origin ? <Game origin={origin} /> : <WithoutServer />
}

/** `home` is the sign-in or the lobby. Only the lobby leads to the account and the world. */
type Page = 'home' | 'account' | 'settings' | 'credits' | 'world'

/** Which page is open, and which one the player just closed. */
function usePages() {
  const [{ page, returnedFrom }, show] = useState<{ page: Page; returnedFrom?: Page }>({ page: 'home' })
  return { page, returnedFrom, open: (next: Page) => show({ page: next, returnedFrom: page }), show }
}

function WithoutServer() {
  const { page, returnedFrom, open } = usePages()
  return <Menu page={page} returnedFrom={returnedFrom} headingRef={usePageFocus(page)} onOpen={open} />
}

/** The menu or the world. The session that Core reports decides what the menu offers. */
function Game({ origin }: { origin: string }) {
  const { page, returnedFrom, open, show } = usePages()
  const account = useAccount(origin, 'game')
  const { transport, session, place } = account
  const signedIn = session?.kind === 'account'
  const heading = usePageFocus(page === 'home' ? place && 'home:' + place : page, returnedFrom !== undefined)
  const admission = useCallback(async () => {
    const result = await transport.read()
    if (result.kind !== 'account') return result.kind
    return result.account.gameplayAccess ? 'eligible' as const : 'ineligible' as const
  }, [transport])
  // The account closes with its session. The next player of this tab starts at the sign-in and in the lobby.
  useEffect(() => { if (!signedIn) show(now => now.page === 'account' ? { page: 'home' } : now) }, [signedIn, show])

  if (page === 'world') return <OnlineWorld origin={origin} session={admission} onMenu={() => {
    open('home')
    // Core may have ended the session or the access while the player was in the world.
    void account.recheck()
  }} />
  return <Menu account={account} page={page} returnedFrom={returnedFrom} headingRef={heading} onOpen={open} />
}

/** The pages outside the world. They read the preferences again each time, because the world can change them too. */
function Menu({ account, page, returnedFrom, headingRef, onOpen }: {
  /** Left out in a build without a server. */
  account?: AccountState
  page: Page
  returnedFrom: Page | undefined
  headingRef: Ref<HTMLHeadingElement>
  onOpen(page: Page): void
}) {
  const graphics = useWorldGraphics()
  const player = usePlayerPreferences()
  const audio = useAudioPreferences()
  const frame = { graphics, player }
  const session = account?.session
  const home = () => onOpen('home')

  if (page === 'settings' || page === 'credits') return <MenuLayout background="account-settings" {...frame}>
    <div className="menu-bar"><Button variant="secondary" onClick={home}>{session?.kind === 'account' ? onlineText.backToMenu : onlineText.back}</Button></div>
    {page === 'settings' ? <>
      <h2 className="menu-title" ref={headingRef} tabIndex={-1}>{menuText.settings}</h2>
      <OnlineSettings audio={audio} graphics={graphics} player={player} />
    </> : <MenuSection title={menuText.credits} headingRef={headingRef}>
      <Credits />
      <p><a href="/about.html">{menuText.about}</a></p>
    </MenuSection>}
  </MenuLayout>
  if (page === 'account' && account && session?.kind === 'account') return <MenuLayout background="account-settings" {...frame}>
    <AccountPage account={account} details={session.account} headingRef={headingRef} onBack={home} />
  </MenuLayout>

  // These entries need no session.
  const entries = <>
    <Button variant="secondary" autoFocus={returnedFrom === 'settings'} onClick={() => onOpen('settings')}>{menuText.settings}</Button>
    <Button variant="secondary" autoFocus={returnedFrom === 'credits'} onClick={() => onOpen('credits')}>{menuText.credits}</Button>
    <a className="ui-button ui-button--secondary" href="/about.html">{menuText.about}</a>
  </>
  if (account && session?.kind === 'account') return <MenuLayout background="lobby" {...frame}>
    <Lobby account={account} details={session.account} headingRef={headingRef} returnedFrom={returnedFrom}
      onPlay={() => onOpen('world')} onAccount={() => onOpen('account')}>{entries}</Lobby>
  </MenuLayout>
  return <MenuLayout background={!account || session ? 'authentication' : undefined} {...frame}>
    {account ? <Authentication account={account} headingRef={headingRef} />
      : <MenuSection title={onlineText.title} headingRef={headingRef}><p>{onlineText.notConfigured}</p></MenuSection>}
    <MenuNav row label={menuText.title}>{entries}</MenuNav>
  </MenuLayout>
}
