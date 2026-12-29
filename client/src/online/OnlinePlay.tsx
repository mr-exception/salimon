import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { AccountPanel } from '../authPreview/AccountPreview.tsx'
import { openPreviewSession } from '../authPreview/session.ts'
import { useAudioPreferences } from '../audio/ExpeditionAudio.tsx'
import { MenuLayout, MenuNav, MenuSection } from '../menu/MenuLayout.tsx'
import { Credits } from '../MenuScreen.tsx'
import { PlayerSettings, usePlayerPreferences } from '../PlayerSettings.tsx'
import { useWorldGraphics } from '../rendering/WorldGraphicsSettings.tsx'
import { Button, Dialog } from '../ui/primitives.tsx'
import { menuText, onlineText } from '../ui/interfaceText.ts'
import { OnlineWorld } from './OnlineWorld.tsx'

/** The game. Every player signs in, and Core admits them to the world. A build without a server only says so. */
export default function OnlinePlay({ origin }: { origin: string | undefined }) {
  return origin ? <SignedIn origin={origin} /> : <StartScreen>
    <MenuSection title={onlineText.title}><p>{onlineText.notConfigured}</p></MenuSection>
  </StartScreen>
}

function SignedIn({ origin }: { origin: string }) {
  const [playing, setPlaying] = useState(false)
  const transport = useMemo(() => openPreviewSession(origin), [origin])
  const session = useCallback(async () => {
    const result = await transport.read()
    if (result.kind !== 'account') return result.kind
    return result.account.gameplayAccess ? 'eligible' as const : 'ineligible' as const
  }, [transport])
  return playing ? <OnlineWorld origin={origin} session={session} onAccount={() => setPlaying(false)} />
    : <StartScreen><AccountPanel origin={origin} entry="game" title={onlineText.title} onPlay={() => setPlaying(true)} /></StartScreen>
}

function StartScreen({ children }: { children: ReactNode }) {
  const graphics = useWorldGraphics()
  const player = usePlayerPreferences()
  const audio = useAudioPreferences()
  const [dialog, setDialog] = useState<'settings' | 'credits'>()
  return <MenuLayout background="authentication" graphics={graphics} player={player}>
    {children}
    <MenuNav label={menuText.title}>
      <Button variant="secondary" onClick={() => setDialog('settings')}>{menuText.settings}</Button>
      <Button variant="secondary" onClick={() => setDialog('credits')}>{menuText.credits}</Button>
      <a href="/about.html">{menuText.about}</a>
    </MenuNav>
    {dialog && <Dialog open title={menuText[dialog]} initialFocus="heading" onDismiss={() => setDialog(undefined)}>
      {dialog === 'settings' ? <PlayerSettings online audio={audio} graphics={graphics} player={player} /> : <Credits />}
    </Dialog>}
  </MenuLayout>
}
