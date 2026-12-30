import { useState, type ReactNode } from 'react'
import { searchManual, useFirstUseGuide } from '../FirstUseGuide.tsx'
import type { GuideProgress } from '../firstUseGuide.ts'
import { cockpitText, onlineText } from '../ui/interfaceText.ts'
import { KeysIcon, NotebookIcon } from '../ui/icons.tsx'
import { Field, PanelColumn, PanelColumns, PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, KeyHint, OverlayDialog } from '../ui/primitives.tsx'
import { guideSignals, onlineGuide, type GuideScene, type OnlineTopic } from './guide.ts'

export function useOnlineGuide({ enabled, ...scene }: GuideScene & { readonly enabled: boolean }) {
  const { eligible, observed } = guideSignals(scene)
  return useFirstUseGuide(onlineGuide, true, enabled, eligible, observed)
}

const keys = (...names: string[]) => <span className="help-keys">{names.map(name => <KeyHint key={name}>{name}</KeyHint>)}</span>
const controls: readonly { readonly name: string; readonly value: ReactNode; readonly detail?: string }[] = [
  { name: 'Walk', value: keys('W', 'A', 'S', 'D'), detail: 'Or right-click the ground. Right-click a thing to choose what to do with it. Walking stops gathering.' },
  { name: 'Use the nearest thing', value: keys('E'), detail: 'Everything else in reach has a button.' },
  { name: 'Equipment', value: keys('I') },
  { name: 'Field notebook', value: keys('M') },
  { name: 'Help', value: keys('F1') },
  { name: 'Close the open window, or stop walking', value: keys('Esc') },
]

export function OnlineHelp({ progress, onReset, onClose }: { progress: GuideProgress<OnlineTopic>; onReset: () => void; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const groups = searchManual(onlineGuide, query), searching = !!query.trim()
  return <OverlayDialog wide open title={onlineText.help} status={<p className="overlay-note">{onlineText.goesOn}</p>} initialFocus="heading" onDismiss={onClose}>
    <PanelColumns>
      <PanelColumn>
        <PanelSection title="Controls" icon={<KeysIcon />}>
          <PanelRows label="Controls">{controls.map(control => <PanelRow key={control.name} {...control} />)}</PanelRows>
          <p>In the cockpit: {cockpitText.camera}</p>
        </PanelSection>
      </PanelColumn>
      <PanelColumn>
        <PanelSection title="Field manual" icon={<NotebookIcon />}>
          <Field label="Search help"><input type="search" value={query} onChange={event => setQuery(event.currentTarget.value)} /></Field>
          {groups.map(({ category, topics }) => <section key={category} className="help-topics" aria-label={category}>
            <h4>{category}</h4>
            {/* A search opens what it finds. */}
            {topics.map(id => <details key={`${id}:${searching}`} open={searching}>
              <summary>{onlineGuide.topics[id].title}{progress[id] === 'complete' && <small> · Completed</small>}</summary>
              <p>{onlineGuide.topics[id].text}</p>
            </details>)}
          </section>)}
          {!groups.length && <p role="status">No help topics match this search.</p>}
          <Button variant="secondary" onClick={onReset}>Reset first-use guide</Button>
        </PanelSection>
      </PanelColumn>
    </PanelColumns>
  </OverlayDialog>
}
