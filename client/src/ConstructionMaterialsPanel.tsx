import { LOCKER_BUILD, LOCKER_MOUNT_ID, LOCKER_CARGO_ID, PLAYTEST_CONSTRUCTION_STORES } from './scoutConstructionPlaytest.ts'
import { useState } from 'react'
import type { ResourceContainerInteraction } from './resourceContainerInteraction.ts'
import { StatusMessage } from './ui/Feedback.tsx'
import { Button, EquipmentDialog, Progress } from './ui/primitives.tsx'
import './resourceContainer.css'

export function ConstructionMaterialsPanel({ interaction, onClose, onChange }: {
  interaction: ResourceContainerInteraction
  onClose: () => void
  onChange: () => void
}) {
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const { session, targetId } = interaction
  const requirements = session.constructionRequirements(targetId)!
  const remaining = session.constructionRemaining(targetId)
  const state = targetId === LOCKER_MOUNT_ID ? session.lockerState : undefined
  const layout = state === 'mount' ? 'Plan utility locker' : state === 'assembling' ? 'Assembling utility locker' : undefined
  return <div className="expedition-ui resource-container">
    <EquipmentDialog open title={interaction.title} eyebrow="Scout / Construction" onDismiss={onClose}
      status={<p>{layout || (Object.keys(remaining).length ? 'Awaiting materials' : 'All materials contributed')}</p>}
      feedback={<StatusMessage priority={interaction.failed ? 'error' : 'status'}>{interaction.message}</StatusMessage>}>
      {state === 'mount' && <>
        <p>{Object.entries(requirements).map(([id, count]) => `${count} × ${session.itemCatalog[id]!.name ?? id}`).join(' · ')}</p>
        <p>{LOCKER_BUILD.ticks / 60} seconds of assembly after funding. Holds whole items in {PLAYTEST_CONSTRUCTION_STORES[LOCKER_CARGO_ID].capacitySlots} slots up to {PLAYTEST_CONSTRUCTION_STORES[LOCKER_CARGO_ID].capacityGrams / 1000} kg.</p>
        <Button onClick={() => { interaction.changeLockerPlan(true); onChange() }}>Place locker placeholder</Button>
      </>}
      {state === 'assembling' && <Progress label="Locker assembly" value={session.snapshot.lockerBuild!.completedTicks} max={LOCKER_BUILD.ticks} unit="ticks" />}
      {state !== 'mount' && state !== 'assembling' && Object.entries(requirements).map(([id, required]) => {
        const name = session.itemCatalog[id]!.name ?? id
        const needed = remaining[id] ?? 0
        const available = session.snapshot.inventory.items[id] ?? 0
        const amount = amounts[id] ?? '1'
        const count = Number(amount)
        const disabledReason = session.error || (!needed ? 'Material requirement met.' : !Number.isSafeInteger(count) || count < 1 || count > Math.min(needed, available) ? 'Enter a whole quantity within the remaining requirement and carried stock.' : undefined)
        return <fieldset key={id}>
          <legend>{name}</legend>
          <p><strong>{required - needed} / {required}</strong> contributed · {available} carried</p>
          <div className="container-fields construction-contribution">
            <label>Quantity<input aria-label={`${name} quantity`} inputMode="numeric" value={amount}
              onChange={event => setAmounts({ ...amounts, [id]: event.target.value })} /></label>
            <Button disabledReason={disabledReason} onClick={() => { interaction.contribute(id, count); onChange() }}>Contribute {name}</Button>
          </div>
        </fieldset>
      })}
      {state === 'awaiting' && <Button variant="secondary" onClick={() => { interaction.changeLockerPlan(false); onChange() }}>Cancel locker plan</Button>}
    </EquipmentDialog>
  </div>
}
