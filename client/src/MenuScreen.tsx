import { useState, type ReactNode, type Ref } from 'react'
import type { usePlayerPreferences } from './PlayerSettings.tsx'
import type { useWorldGraphics } from './rendering/WorldGraphicsSettings.tsx'
import { Button, Dialog } from './ui/primitives.tsx'
import { menuText } from './ui/interfaceText.ts'
import './expedition-menu.css'

/** The screen before play of the local test game: wordmark, settings, credits and the About page around what the game offers first. */
export function MenuScreen({ graphics, player, settings, headingRef, children, entries, after, dialogs, busy = false }: {
  graphics: ReturnType<typeof useWorldGraphics>
  player: ReturnType<typeof usePlayerPreferences>
  settings: ReactNode
  headingRef?: Ref<HTMLHeadingElement>
  /** Between the wordmark and the menu. */
  children?: ReactNode
  /** First entries of the menu. */
  entries?: ReactNode
  after?: ReactNode
  dialogs?: ReactNode
  /** Hides the menu while the game opens. */
  busy?: boolean
}) {
  const [dialog, setDialog] = useState<'settings' | 'credits'>()
  return <main className="expedition-menu expedition-ui"
      data-ui-scale={player.preferences.uiScale} data-interface-motion={player.reducedMotion ? 'off' : graphics.preferences.interfaceMotion}>
      <div className="menu-celestial" aria-hidden="true"><div className="menu-planet" /></div>
      <div className="menu-content">
        <h1 ref={headingRef} tabIndex={-1}><img src="/branding/wordmark.svg" alt="Salimon" width={510} height={120} /></h1>
        {children}
        {!busy && <>
          <nav aria-label={menuText.title}>
            {entries}
            <Button variant="secondary" onClick={() => setDialog('settings')}>{menuText.settings}</Button>
            <Button variant="secondary" onClick={() => setDialog('credits')}>{menuText.credits}</Button>
            <a href="/about.html">{menuText.about}</a>
          </nav>
          {after}
        </>}
      </div>
      {dialog === 'settings' && <Dialog open title={menuText.settings} initialFocus="heading" onDismiss={() => setDialog(undefined)}>
        {settings}
      </Dialog>}
      {dialog === 'credits' && <Dialog open title={menuText.credits} initialFocus="heading" onDismiss={() => setDialog(undefined)}>
        <Credits />
      </Dialog>}
      {dialogs}
    </main>
}

export function Credits() {
  return <>
    <p>Salimon is developed by the Salimon project contributors.</p>
    <p><a href="https://github.com/mr-exception/salimon">Source code and contributors</a></p>
  </>
}
