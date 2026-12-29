import { useCallback, useState, type ReactNode } from 'react'
import { Authentication } from '../authPreview/Authentication.tsx'
import { SignedInAccount } from '../authPreview/SignedInAccount.tsx'
import { useAccount } from '../authPreview/useAccount.ts'
import { useAudioPreferences } from '../audio/ExpeditionAudio.tsx'
import type { MenuBackground } from '../menu/backgrounds.ts'
import { MenuLayout, MenuNav, MenuSection } from '../menu/MenuLayout.tsx'
import { Credits } from '../MenuScreen.tsx'
import { PlayerSettings, usePlayerPreferences } from '../PlayerSettings.tsx'
import { useWorldGraphics } from '../rendering/WorldGraphicsSettings.tsx'
import { Button, Dialog } from '../ui/primitives.tsx'
import { menuText, onlineText } from '../ui/interfaceText.ts'
import { OnlineWorld } from './OnlineWorld.tsx'

/** The game. Every player signs in, and Core admits them to the world. A build without a server only says so. */
export default function OnlinePlay({ origin }: { origin: string | undefined }) {
  return origin ? <SignedIn origin={origin} /> : <StartScreen background="authentication">
    <MenuSection title={onlineText.title}><p>{onlineText.notConfigured}</p></MenuSection>
  </StartScreen>
}

function SignedIn({ origin }: { origin: string }) {
  const [playing, setPlaying] = useState(false)
  const account = useAccount(origin, 'game')
  const { transport } = account
  const session = useCallback(async () => {
    const result = await transport.read()
    if (result.kind !== 'account') return result.kind
    return result.account.gameplayAccess ? 'eligible' as const : 'ineligible' as const
  }, [transport])
  // Core may have ended the session or the access while the player was in the world.
  function leaveWorld() {
    setPlaying(false)
    void account.recheck()
  }
  if (playing) return <OnlineWorld origin={origin} session={session} onAccount={leaveWorld} />
  if (account.session?.kind === 'account') return <StartScreen background="lobby"><SignedInAccount account={account} onPlay={() => setPlaying(true)} /></StartScreen>
  return <StartScreen background={account.session && 'authentication'}><Authentication account={account} /></StartScreen>
}

function StartScreen({ background, children }: { background: MenuBackground | undefined; children: ReactNode }) {
  const graphics = useWorldGraphics()
  const player = usePlayerPreferences()
  const audio = useAudioPreferences()
  const [dialog, setDialog] = useState<'settings' | 'credits'>()
  return <MenuLayout background={background} graphics={graphics} player={player}>
    {children}
    <MenuNav row label={menuText.title}>
      <Button variant="secondary" onClick={() => setDialog('settings')}>{menuText.settings}</Button>
      <Button variant="secondary" onClick={() => setDialog('credits')}>{menuText.credits}</Button>
      <a href="/about.html">{menuText.about}</a>
    </MenuNav>
    {dialog && <Dialog open title={menuText[dialog]} initialFocus="heading" onDismiss={() => setDialog(undefined)}>
      {dialog === 'settings' ? <PlayerSettings online audio={audio} graphics={graphics} player={player} /> : <Credits />}
    </Dialog>}
  </MenuLayout>
}
