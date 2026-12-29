import { useCallback, useEffect, useState, type Ref } from 'react'
import { Authentication } from '../authPreview/Authentication.tsx'
import { SignedInAccount } from '../authPreview/SignedInAccount.tsx'
import { useAccount, type AccountState } from '../authPreview/useAccount.ts'
import { useAudioPreferences } from '../audio/ExpeditionAudio.tsx'
import { MenuLayout, MenuNav, MenuSection } from '../menu/MenuLayout.tsx'
import { usePageFocus } from '../menu/usePageFocus.ts'
import { Credits } from '../MenuScreen.tsx'
import { PlayerSettings, usePlayerPreferences } from '../PlayerSettings.tsx'
import { useWorldGraphics } from '../rendering/WorldGraphicsSettings.tsx'
import { Button, Dialog } from '../ui/primitives.tsx'
import { menuText, onlineText } from '../ui/interfaceText.ts'
import { Lobby } from './Lobby.tsx'
import { OnlineWorld } from './OnlineWorld.tsx'

/** The game. Every player signs in, and Core admits them to the world. A build without a server only says so. */
export default function OnlinePlay({ origin }: { origin: string | undefined }) {
  return origin ? <Game origin={origin} /> : <WithoutServer />
}

function WithoutServer() {
  const { frame, entries, dialogs } = useMenu()
  return <MenuLayout background="authentication" {...frame}>
    <MenuSection title={onlineText.title}><p>{onlineText.notConfigured}</p></MenuSection>
    <MenuNav row label={menuText.title}>{entries}</MenuNav>
    {dialogs}
  </MenuLayout>
}

type Page = 'lobby' | 'account' | 'world'

/** The sign-in, the lobby, the account or the world. The session that Core reports decides which of them are open. */
function Game({ origin }: { origin: string }) {
  const [page, setPage] = useState<Page>('lobby')
  const [returnedFrom, setReturnedFrom] = useState<Page>()
  const account = useAccount(origin, 'game')
  const { transport, session } = account
  const signedIn = session?.kind === 'account'
  const heading = usePageFocus(page === 'world' ? page : signedIn ? page : account.place)
  const admission = useCallback(async () => {
    const result = await transport.read()
    if (result.kind !== 'account') return result.kind
    return result.account.gameplayAccess ? 'eligible' as const : 'ineligible' as const
  }, [transport])
  // The next player of this tab starts in the lobby.
  useEffect(() => { if (!signedIn) { setPage('lobby'); setReturnedFrom(undefined) } }, [signedIn])
  function open(next: Page) {
    setReturnedFrom(page)
    setPage(next)
  }

  if (page === 'world') return <OnlineWorld origin={origin} session={admission} onMenu={() => {
    open('lobby')
    // Core may have ended the session or the access while the player was in the world.
    void account.recheck()
  }} />
  return <Menu account={account} page={page} returnedFrom={returnedFrom} headingRef={heading} onOpen={open} />
}

/** The pages outside the world. They read the preferences again each time, because the world can change them too. */
function Menu({ account, page, returnedFrom, headingRef, onOpen }: {
  account: AccountState
  page: 'lobby' | 'account'
  returnedFrom: Page | undefined
  headingRef: Ref<HTMLHeadingElement>
  onOpen(page: Page): void
}) {
  const { frame, entries, dialogs } = useMenu()
  const { session } = account
  if (session?.kind !== 'account') return <MenuLayout background={session && 'authentication'} {...frame}>
    <Authentication account={account} headingRef={headingRef} />
    <MenuNav row label={menuText.title}>{entries}</MenuNav>
    {dialogs}
  </MenuLayout>
  if (page === 'account') return <MenuLayout background="account-settings" {...frame}>
    <Button variant="secondary" className="menu-back" onClick={() => onOpen('lobby')}>{onlineText.backToMenu}</Button>
    <SignedInAccount account={account} headingRef={headingRef} />
  </MenuLayout>
  return <MenuLayout background="lobby" {...frame}>
    <Lobby account={account} details={session.account} headingRef={headingRef} returnedFrom={returnedFrom}
      onPlay={() => onOpen('world')} onAccount={() => onOpen('account')}>{entries}</Lobby>
    {dialogs}
  </MenuLayout>
}

/** What every page of the menu shares: the preferences, and the entries that need no session. */
function useMenu() {
  const graphics = useWorldGraphics()
  const player = usePlayerPreferences()
  const audio = useAudioPreferences()
  const [dialog, setDialog] = useState<'settings' | 'credits'>()
  return {
    frame: { graphics, player },
    entries: <>
      <Button variant="secondary" onClick={() => setDialog('settings')}>{menuText.settings}</Button>
      <Button variant="secondary" onClick={() => setDialog('credits')}>{menuText.credits}</Button>
      <a className="ui-button ui-button--secondary" href="/about.html">{menuText.about}</a>
    </>,
    dialogs: dialog && <Dialog open title={menuText[dialog]} initialFocus="heading" onDismiss={() => setDialog(undefined)}>
      {dialog === 'settings' ? <PlayerSettings online audio={audio} graphics={graphics} player={player} /> : <Credits />}
    </Dialog>,
  }
}
