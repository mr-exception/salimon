import { formatCargoKilograms } from './metricFormat.ts'
import type { WarningLevel } from './audio/interfaceAudio.ts'
import { EquipmentHud } from './EquipmentHud.tsx'
import { GearNoticeTracker, equipmentHudReadout } from './equipmentHud.ts'
import { EquipmentIcon } from './rendering/EquipmentIcon.tsx'
import { MarkerDeployment } from './MarkerDeployment.tsx'
import { METER } from './survival.ts'
import { type TopDownState } from './topDownRuntime.ts'
import { RESOURCE_CATALOG, ResourceSession } from './resourceSession.ts'
import { resourceInventoryUsage } from './resourceInventory.ts'
import { Button, KeyHint, Meter, UtilityPanel } from './ui/primitives.tsx'
import { StatusMessage } from './ui/Feedback.tsx'
import type { RefObject } from 'react'
interface SurvivalHudProps {
  state: TopDownState
  resourceSession: ResourceSession | null
  paused: boolean
  warning: string
  warningLevel?: WarningLevel
  touchdown: boolean
  saveStatus: string
  showSaved: boolean
  gearNotices: GearNoticeTracker
  powerMessage: string
  onFreshRun(): void
  onRecovery?(): void
  onTogglePause(): void
  onHelp(): void
  onSettings?(): void
  onReturnToMenu?(): void
}

export function SurvivalHud({ state, resourceSession, paused, warning, warningLevel, touchdown, saveStatus, showSaved, gearNotices, powerMessage, onFreshRun, onRecovery, onTogglePause, onHelp, onSettings, onReturnToMenu }: SurvivalHudProps) {
  const vital = resourceSession?.survival
  const destroyed = state.scoutLocation.ship.mode === 'destroyed'
  const ended = destroyed || vital?.health === 0
  const recorded = resourceSession?.snapshot
  const seconds = recorded ? Math.floor(recorded.survival.activeTicks / 60) : 0
  return <aside className="survival-hud" aria-label="Survival condition">
      {vital ? <>
        <StatusMessage priority={warningLevel === 'critical' ? 'critical' : 'status'}>{[paused ? 'Paused · active time stopped' : '', warning].filter(Boolean).join(' · ')}</StatusMessage>
        <div className="vital-meters">
        <div className="ui-meter"><span>Health: {Math.ceil(vital.health)} / 200 HP</span><meter aria-label="Health" min={0} max={200} value={vital.health} aria-valuetext={`${vital.health} / 200 HP`} /></div>
        <Meter label="Hunger" value={Math.ceil(vital.hunger / METER * 100)} max={100} unit="" />
        <Meter label="Fatigue" value={Math.ceil(vital.fatigue / METER * 100)} max={100} unit="" />
        </div>
        {ended && recorded ? <section aria-label="Journey ended">
          <h2>Journey ended</h2>
          <p>{destroyed ? 'Scout destroyed.' : 'The pilot reached zero health.'}</p>
          <p>{state.scoutLocation.binding ? `Location: ${state.scoutLocation.body.name}` : 'Location: aboard the Scout'}</p>
          <p>Recorded active time: {Math.floor(seconds / 60)} min {seconds % 60} s</p>
          <p>Recorded regions visited: {recorded.journal.visits.length}</p>
          {!destroyed && <Button variant="secondary" disabledReason={resourceSession?.error || undefined} onClick={onFreshRun}>Start fresh character · keep world resources</Button>}
        </section> : <button onClick={event => { event.currentTarget.blur(); onTogglePause() }}>{paused ? 'Resume' : 'Pause'} [P]</button>}
        {showSaved && !resourceSession?.error && <p data-autosave-status role="status">{saveStatus}</p>}
      </> : <p role="status">{saveStatus}</p>}
      {resourceSession && <EquipmentHud readout={equipmentHudReadout(resourceSession,gearNotices)} />}
      {resourceSession?.error && <StatusMessage priority="error">{resourceSession.error}</StatusMessage>}
      {powerMessage && <StatusMessage priority="critical">{powerMessage}</StatusMessage>}
      {touchdown && <StatusMessage priority="confirmation">Touchdown · Scout grounded.</StatusMessage>}
      {state.scoutLocation.boardingDoor === 'closed' && <p data-boarding-door-status>Aft door: closed{state.scoutLocation.binding === null ? ' · flight lock' : ''}</p>}
      {state.cockpit.view === 'radar' && resourceSession?.feedback && <StatusMessage>{resourceSession.feedback}</StatusMessage>}
      {onRecovery && <Button variant="secondary" onClick={onRecovery}>Return to main menu for recovery</Button>}
      {paused && onReturnToMenu && <nav aria-label="Pause menu" className="pause-menu-actions">
        <Button variant="secondary" onClick={onSettings}>Settings</Button>
        <Button variant="secondary" onClick={onReturnToMenu}>Return to main menu</Button>
      </nav>}
      <Button data-field-help variant="secondary" onClick={onHelp}>Help</Button>
    </aside>
}

interface InventoryHudProps {
  wholeItems?: import('react').ReactNode
  resourceSession: ResourceSession | null
  paused: boolean
  saveStatus: string
  inventoryOpen: boolean
  inventoryTrigger: RefObject<HTMLButtonElement | null>
  inventoryPanel: RefObject<HTMLDivElement | null>
  toggleInventory(open: boolean, restoreFocus?: boolean): void
  onEquipment(): void
  onChange(): void
}

export function InventoryHud({ resourceSession, paused, saveStatus, inventoryOpen, inventoryTrigger, inventoryPanel, toggleInventory, onEquipment, onChange, wholeItems }: InventoryHudProps) {
  const usage = resourceSession && resourceInventoryUsage(resourceSession.snapshot.inventory, RESOURCE_CATALOG, resourceSession.itemCatalog)
  return <aside className="resource-hud" aria-label="Resource inventory" data-gathering={resourceSession?.activeSourceId ?? ''}>
        <button ref={inventoryTrigger} aria-expanded={inventoryOpen} aria-controls="field-inventory" onClick={() => toggleInventory(!inventoryOpen)}>Field inventory <KeyHint>I</KeyHint></button>
        {resourceSession && usage && <>
          {!wholeItems && <><p data-inventory-weight><strong>{formatCargoKilograms(usage.grams)}</strong> / {formatCargoKilograms(resourceSession.snapshot.inventory.capacityGrams)} kg</p>
          <p data-inventory-slots><strong>{usage.slots}</strong> / {resourceSession.snapshot.inventory.capacitySlots} slots</p></>}
          <div id="field-inventory" ref={inventoryPanel} className="hud-utility" data-ui-utility hidden={!inventoryOpen} tabIndex={-1} onKeyDown={event => { if (event.code !== 'Escape') event.stopPropagation() }}>
          <UtilityPanel title={wholeItems ? "Carried whole items" : "Carried resources and items"}>
          {wholeItems ?? <><ul aria-label="Raw resources">{Object.entries(RESOURCE_CATALOG).map(([id, entry]) => <li key={id}>{entry.name} <span data-resource={id}>{formatCargoKilograms(resourceSession.snapshot.inventory.quantities[id] ?? 0)} kg</span></li>)}</ul>
          <p className="resource-note">Each carried raw type uses 1 slot.</p>
          <ul aria-label="Count items">{Object.entries(resourceSession.snapshot.inventory.items).map(([id, count]) => {
            const meta = resourceSession.itemCatalog[id]!
            return <li className="count-item" key={id} data-item={id}><span>{meta.name ?? id} × {count}</span><span>{formatCargoKilograms(count * meta.gramsPerItem)} kg · {Math.ceil(count / meta.stackSize)} slots</span></li>
          })}</ul>
          <Button onClick={onEquipment}>Equipment and storage</Button>
          <MarkerDeployment session={resourceSession} blocked={paused || resourceSession.survival.health === 0 || !!resourceSession.error} onChange={onChange} />
          {!Object.keys(resourceSession.snapshot.inventory.items).length && <p data-empty-items>No items carried.</p>}
          <p className="resource-note">{resourceSession.error || saveStatus}</p>
          </>}
          <Button onClick={() => toggleInventory(false, true)}>Close inventory</Button>
          </UtilityPanel></div>
        </>}
        <button disabled={!resourceSession || !!resourceSession.error || resourceSession.survival.health === 0 || paused} aria-pressed={resourceSession?.equipped ?? false} onClick={event => { resourceSession?.toggleTool(); event.currentTarget.blur(); onChange() }}><EquipmentIcon />{resourceSession?.equipped ? 'Stow gathering tool' : 'Equip gathering tool'}</button>
        {(!resourceSession || resourceSession.error) && <StatusMessage announce={!resourceSession?.error}>{resourceSession?.error || saveStatus}</StatusMessage>}
      </aside>
}
