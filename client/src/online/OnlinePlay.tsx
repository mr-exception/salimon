import { useCallback, useMemo, useState } from 'react'
import AccountPreview from '../authPreview/AccountPreview.tsx'
import { openPreviewSession } from '../authPreview/session.ts'
import { onlineText } from '../ui/interfaceText.ts'
import '../ui/primitives.tsx'
import { OnlineWorld } from './OnlineWorld.tsx'

/** Online play behind an explicit build setting. Without a server it says so and never opens a local game. */
export default function OnlinePlay({ origin }: { origin: string | undefined }) {
  return origin ? <SignedIn origin={origin} /> : <main className="expedition-ui account-preview">
    <section className="ui-panel account-preview__panel" aria-labelledby="online-heading">
      <h1 id="online-heading">{onlineText.title}</h1>
      <p>{onlineText.notConfigured}</p>
    </section>
  </main>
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
    : <AccountPreview origin={origin} title={onlineText.title} onPlay={() => setPlaying(true)} />
}
