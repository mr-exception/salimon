import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { StatusMessage } from '../src/ui/Feedback.tsx'
import { EquipmentTransferDialog } from '../src/ui/EquipmentTransferDialog.tsx'
import { Capacity, ContextSurface, Field, PanelColumn, PanelColumns, PanelRow, PanelRows, PanelSection } from '../src/ui/panels.tsx'
import { Button, ContextPrompt, EquipmentDialog, Progress } from '../src/ui/primitives.tsx'
import './assets/fonts.css'
import '../src/styles.css'
import '../src/topDown.css'
import './ui-panels.css'

/** Illustrative values. No control here sends a command. */
const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"><path d={d} /></svg>
const box = <Icon d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8" />
const enter = <Icon d="M10 4h9v16h-9M3 12h11M10 8l4 4-4 4" />
const wrench = <Icon d="M14 6a4 4 0 015-1l-3 3 1 2 2 1 3-3a4 4 0 01-6 5L8 21l-3-3 8-8a4 4 0 011-4z" />

type Outcome = 'idle' | 'pending' | 'error' | 'confirmation' | 'critical'
const messages: Record<Outcome, string> = { idle: '', pending: 'Waiting for the server.', error: 'The server refused. Nothing changed.',
  confirmation: 'Repaired.', critical: 'This cannot be undone.' }

const cargo = { grams: 4250, capacityGrams: 10000, slots: 5, capacitySlots: 12 }
const carried = <><Capacity label="Carried weight" {...cargo} />
  <PanelRows label="Carried items">
    <PanelRow icon={box} name="Banded mineral" detail="100 g each" value="×3" />
    <PanelRow icon={box} name="Plate biomass" detail="50 g each" value="×2" />
  </PanelRows></>

function Gallery({ scene, scale }: { scene: string; scale: string }) {
  const [open, setOpen] = useState<'wide' | 'paired' | 'short' | null>(null)
  const [outcome, setOutcome] = useState<Outcome>('idle')
  const [clicks, setClicks] = useState(0)
  const close = () => setOpen(null)
  const blocked = outcome === 'pending'
  const feedback = <StatusMessage label="Server feedback" priority={outcome === 'idle' ? 'status' : outcome}>{messages[outcome]}</StatusMessage>
  return <main className={`expedition-ui scene scene--${scene}`} data-ui-scale={scale}>
    <div className="fixture-actions">
      <Button onClick={() => setOpen('wide')}>Open two columns</Button>
      <Button onClick={() => setOpen('paired')}>Open paired panes</Button>
      <Button onClick={() => setOpen('short')}>Open short decision</Button>
    </div>
    <div className="fixture-context">
      <ContextSurface title="Cargo cabinet">
        <ContextPrompt binding="E">Open the storage</ContextPrompt>
        <Button variant="secondary">Look at it</Button>
      </ContextSurface>
    </div>
    <EquipmentDialog wide open={open === 'wide'} title="Sample device" eyebrow="Scout / Cabin" icon={box} onDismiss={close} feedback={feedback}
      status={<StatusMessage label="Device status">Works. Its values are examples.</StatusMessage>}>
      <PanelColumns>
        <PanelColumn>
          <PanelSection title="Access" icon={enter}>
            <p>The one main physical action of a device is amber.</p>
            <Button variant="mechanical" unavailable={blocked} onClick={() => setClicks(clicks + 1)}>Enter the device</Button>
          </PanelSection>
          <PanelSection title="Every kind of button">
            <div className="ui-row-actions">
              <Button>Primary</Button><Button variant="secondary">Secondary</Button><Button variant="danger">Destroy…</Button>
              <Button active>Chosen</Button><Button pending onClick={() => setClicks(clicks + 1)}>Saving</Button>
              <Button disabledReason="A code has 8 letters and digits." onClick={() => setClicks(clicks + 1)}>Offer</Button>
            </div>
            <p>Activations: <output>{clicks}</output></p>
          </PanelSection>
          <PanelSection title="Outcome" status="Fixture control">
            <Field label="Shown outcome"><select value={outcome} onChange={event => setOutcome(event.target.value as Outcome)}>
              {Object.keys(messages).map(name => <option key={name}>{name}</option>)}</select></Field>
          </PanelSection>
        </PanelColumn>
        <PanelColumn>
          <PanelSection title="Status" icon={box} status="Level 0">
            <Progress label="Condition" value={992} max={1000} unit="points" />
            <PanelRows label="Readings">
              <PanelRow name="Carried mineral" value="3" />
              <PanelRow name="Assignment" value="Assigned to you" />
            </PanelRows>
          </PanelSection>
          <PanelSection title="Maintenance" icon={wrench}>
            <PanelRows label="Services">
              <PanelRow icon={wrench} name="Restore condition" detail="1 mineral restores up to 100 points."><Button unavailable={blocked}>Restore</Button></PanelRow>
              <PanelRow icon={wrench} name="Upgrade durability" detail="Next: 4 mineral and 2 biomass."><Button variant="secondary" disabledReason="You do not carry enough material.">Upgrade</Button></PanelRow>
            </PanelRows>
          </PanelSection>
        </PanelColumn>
      </PanelColumns>
    </EquipmentDialog>
    <EquipmentTransferDialog open={open === 'paired'} title="Sample storage" eyebrow="Scout / Cargo cabinet" onDismiss={close} feedback={feedback}
      moduleContent={<PanelSection title="Stored items" status="2 kinds"><Capacity label="Stored weight" grams={500000} capacityGrams={500000} slots={40} capacitySlots={40} />
        <PanelRows label="Stored items"><PanelRow icon={box} name="Banded mineral" value="×9"><Button>Take 1</Button></PanelRow></PanelRows></PanelSection>}
      inventoryContent={carried}>{null}</EquipmentTransferDialog>
    <EquipmentDialog open={open === 'short'} title="Give up the device?" eyebrow="Sample decision" onDismiss={close} dismissLabel="Keep it"
      actions={<Button variant="danger" onClick={close}>Give it up</Button>}>
      <StatusMessage priority="critical">Without it you cannot rest safely.</StatusMessage>
    </EquipmentDialog>
  </main>
}
const query = new URLSearchParams(location.search)
createRoot(document.getElementById('root')!).render(<Gallery scene={query.get('scene') === 'space' ? 'space' : 'ground'} scale={query.get('scale') ?? '100'} />)
