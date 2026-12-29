import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { menuBackgrounds, type MenuBackground } from '../../src/menu/backgrounds.ts'
import { MenuLayout, MenuNav, MenuSection } from '../../src/menu/MenuLayout.tsx'
import { usePlayerPreferences } from '../../src/PlayerSettings.tsx'
import { useWorldGraphics } from '../../src/rendering/WorldGraphicsSettings.tsx'
import { StatusMessage } from '../../src/ui/Feedback.tsx'
import { Button, Dialog } from '../../src/ui/primitives.tsx'
import '../../src/styles.css'

/** Every part of the menu in each of its states, on the picture that the address names. */
function Page({ background }: { background: MenuBackground }) {
  const [open, setOpen] = useState(false)
  return <MenuLayout background={background} graphics={useWorldGraphics()} player={usePlayerPreferences()}>
    <MenuSection title="Parts" eyebrow="Fixture">
      <StatusMessage>A plain status.</StatusMessage>
      <StatusMessage priority="error">Something failed.</StatusMessage>
      <Button>Primary</Button> <Button pending>Pending</Button> <Button variant="danger">Danger</Button>
      <p>Text with <a href="#link">a link</a>.</p>
    </MenuSection>
    <MenuNav label="Entries">
      <Button variant="secondary" onClick={() => setOpen(true)}>Open dialog</Button>
      <Button variant="secondary" disabledReason="Not available here.">Disabled</Button>
      <a className="ui-button ui-button--secondary" href="#about">About</a>
    </MenuNav>
    <Dialog open={open} title="Example" initialFocus="heading" onDismiss={() => setOpen(false)}><p>Words in a dialog.</p></Dialog>
  </MenuLayout>
}

const name = new URLSearchParams(location.search).get('background') ?? ''
if (!(name in menuBackgrounds)) throw new Error('Unknown background ' + name)
createRoot(document.getElementById('root')!).render(<Page background={name as MenuBackground} />)
