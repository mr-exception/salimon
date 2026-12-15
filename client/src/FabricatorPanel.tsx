import { useEffect, useId, useRef, useState } from 'react'
import type { InterfaceCue } from './audio/interfaceAudio.ts'
import { gearName } from './equipment.ts'
import { fabricatorClaimCapacityError, type ContainerDirection, type ResourceContainerInteraction } from './resourceContainerInteraction.ts'
import { resourceInventoryUsage } from './resourceInventory.ts'
import { resourceStoreMass } from './resourceLedger.ts'
import { RESOURCE_CATALOG, type ResourceSession } from './resourceSession.ts'
import { FABRICATOR_GRAMS, FABRICATOR_INPUT_ID, FABRICATOR_ITEMS, FABRICATOR_TICKS, FABRICATOR_WATTS, MARKER_KIT_ID } from './scoutFabricator.ts'
import { EquipmentTransferDialog } from './ui/EquipmentTransferDialog.tsx'
import { StatusMessage } from './ui/Feedback.tsx'
import { Button, EquipmentDialog, Progress } from './ui/primitives.tsx'
import './fabricatorPanel.css'

const kit = FABRICATOR_ITEMS[MARKER_KIT_ID]
const kg = (grams: number) => grams / 1000
const directionLabel = (direction: ContainerDirection) => direction === 'deposit'
  ? 'Your Inventory → Fabricator ingredients' : 'Fabricator ingredients → Your Inventory'

type Operations = {
  interaction: ResourceContainerInteraction
  onCue: (cue: InterfaceCue) => void
  onChange: () => void
}

export function FabricatorPanel({ session, operations, onClose }: { session: ResourceSession; operations?: Operations; onClose: () => void }) {
  const { core, fabricator: { job, tray }, stores } = session.snapshot
  const input = stores[FABRICATOR_INPUT_ID]
  const direct = session.usesDirectCrafting
  const available = direct ? session.availableCraftingItems('mineral') : 0
  const reserved = job?.reservedGrams ?? 0
  const used = (input ? resourceStoreMass(input, RESOURCE_CATALOG) : 0) + reserved
  const missing = Math.max(0, FABRICATOR_GRAMS - (direct ? available * session.itemCatalog.mineral!.gramsPerItem : input?.quantities.mineral ?? 0))
  const blockedClaim = tray ? fabricatorClaimCapacityError(session) : undefined
  const state = session.error ? 'Saving blocked · processing stopped'
    : tray ? 'Complete · output ready to collect'
    : job ? job.powerPaused ? 'Paused · insufficient Core power' : 'Powered · fabricating'
    : missing ? 'Blocked · missing ingredients' : 'Ready · one job available'
  const interaction = operations?.interaction
  const report = (accepted: boolean, cue: InterfaceCue = 'uiConfirm') => {
    operations?.onCue(accepted ? cue : 'uiReject')
    operations?.onChange()
  }
  const start = interaction && <Button disabledReason={interaction.startBlocked} onClick={() => report(interaction.start())}>Start fabrication</Button>
  const card = <>
    <section className="fabricator-readout" aria-label="Recipe and job">
      <StatusMessage label="Fabricator operating status" priority={session.error || job?.powerPaused ? 'error' : 'status'}>{state}</StatusMessage>
      <h3>{kit.name}</h3>
      <p>{direct ? '1 ×' : `${FABRICATOR_GRAMS.toLocaleString('en-US')} g`} Banded mineral → 1 kit · {kit.gramsPerItem.toLocaleString('en-US')} g · 1 slot</p>
      <small>{FABRICATOR_TICKS / 60} s at {FABRICATOR_WATTS.toLocaleString('en-US')} W · {((FABRICATOR_TICKS / 60) * FABRICATOR_WATTS).toLocaleString('en-US')} J</small>
      {missing > 0 && !job && !tray && <p>{direct ? 'Requires one Banded mineral in carried inventory or authorized Scout storage.' : `Missing ${missing} g Banded mineral in the ingredient buffer.`}</p>}
      {job ? <><Progress label="Fabrication progress" value={FABRICATOR_TICKS - job.remainingTicks} max={FABRICATOR_TICKS} unit="ticks" />
        <p data-fabricator-job>Job #{job.id} · {job.remainingTicks} ticks remaining ({(job.remainingTicks / 60).toFixed(2)} s) · {reserved} g reserved</p></>
        : <p>Queue: 0 / 1 active</p>}
      <small data-fabricator-power>Core reserve: {core.reserveJ60 / 60} J · job draw: {session.corePowerTick === null ? '— W · awaiting simulation tick' : `${session.corePower.drawnJ60} W · last committed tick`}</small>
      {start}
    </section>
    {direct ? <section className="fabricator-readout" aria-label="Available ingredients">
      <h3>Available ingredients</h3>
      <p>{available} × Banded mineral across carried inventory and authorized Scout storage</p>
      {job && <p>{reserved} g committed to the active job</p>}
    </section> : input && <section className="fabricator-readout" aria-label="Ingredient reserve">
      <h3>Ingredient reserve</h3>
      <strong data-container-capacity>{kg(used)} / {kg(input.capacityGrams)} kg</strong>
      <progress aria-label="Ingredient reserve weight" value={used} max={input.capacityGrams}
        aria-valuetext={`${kg(used)} / ${kg(input.capacityGrams)} kg`} />
      <small>{kg(reserved)} kg reserved for the active job · {kg(input.capacityGrams - used)} kg free</small>
      <ul className="fabricator-materials">{Object.entries(RESOURCE_CATALOG).map(([id, item]) => <li key={id}>
        <span>{item.name}</span><span data-container-raw={id}>{input.quantities[id] ?? 0} g / {kg(input.quantities[id] ?? 0)} kg unused</span>
      </li>)}</ul>
    </section>}
    <section className="fabricator-readout" aria-label="Output tray">
      <h3>Output tray</h3>
      <p data-fabricator-tray>{tray ? `${tray.count} ${kit.name} · ${kit.gramsPerItem.toLocaleString('en-US')} g · job #${tray.jobId}` : 'Empty · 0 / 1'}</p>
      {tray && <>
        <small>{blockedClaim?.replace(/^Player /, 'Your Inventory ') ?? 'Clear the tray to start another job.'}</small>
        {interaction && <div className="fabricator-claim">
          <strong>Fabricator output tray → Your Inventory</strong>
          <Button disabledReason={interaction.machineBlocked} onClick={() => report(interaction.claim())}>Claim output</Button>
        </div>}
      </>}
    </section>
  </>
  const props = { open: true, title: 'Fabricator', eyebrow: 'Scout / Manufacturing', onDismiss: onClose }
  if (!interaction || !operations) return <div className="expedition-ui resource-container fabricator-console">
    <EquipmentDialog {...props}>{card}</EquipmentDialog>
  </div>

  const tone = interaction.failed || session.error ? 'error' : interaction.pending ? 'pending' : interaction.message ? 'confirmation' : 'neutral'
  return <div className="expedition-ui resource-container fabricator-console">
    <EquipmentTransferDialog {...props} moduleContent={card} inventoryContent={<FabricatorInventory session={session} />}
      feedback={<StatusMessage label="Container feedback" priority={tone === 'neutral' ? 'status' : tone}>{session.error || interaction.message}</StatusMessage>}>
      {!direct && <IngredientTransfer operations={operations} />}
    </EquipmentTransferDialog>
  </div>
}

function FabricatorInventory({ session }: { session: ResourceSession }) {
  const inventory = session.snapshot.inventory
  const used = resourceInventoryUsage(inventory, RESOURCE_CATALOG, session.itemCatalog)
  const gear = inventory.equipment?.instances.filter(item => item.location.kind === 'inventory') ?? []
  return <>
    <Progress label="Carried weight" value={kg(used.grams)} max={kg(inventory.capacityGrams)} unit="kg" />
    <small>{used.slots} / {inventory.capacitySlots} slots · {kg(inventory.capacityGrams - used.grams)} kg free</small>
    <h3>{session.wholeCargo ? "Carried materials" : "Carried raw resources"}</h3>
    <ul className="fabricator-materials">{Object.entries(RESOURCE_CATALOG).map(([id, item]) => <li key={id}>
      <span>{item.name}</span><span>{kg(session.materialGrams(id))} kg</span>
    </li>)}</ul>
    <h3>Carried items and gear</h3>
    <ul className="fabricator-materials">
      <li><span>{kit.name}</span><span>×{inventory.items[MARKER_KIT_ID] ?? 0}</span></li>
      {Object.entries(inventory.items).filter(([id]) => id !== MARKER_KIT_ID && !Object.hasOwn(RESOURCE_CATALOG, id)).map(([id, count]) =>
        <li key={id}><span>{session.itemCatalog[id]?.name ?? id}</span><span>×{count}</span></li>)}
      {gear.map(item => <li key={item.id}><span>{gearName(item.definitionId)}</span><span>Carried gear</span></li>)}
    </ul>
  </>
}

function IngredientTransfer({ operations: { interaction, onCue, onChange } }: { operations: Operations }) {
  const [resource, setResource] = useState('mineral')
  const [grams, setGrams] = useState('1000')
  const hint = useId()
  const confirm = useRef<HTMLButtonElement>(null)
  const deposit = useRef<HTMLButtonElement>(null)
  const withdrawal = useRef<HTMLButtonElement>(null)
  const { session, pending } = interaction
  const blocked = session.error ? 'Saving is blocked. Reload after resolving storage access.' : undefined
  useEffect(() => { if (pending) confirm.current?.focus() }, [pending])

  function review(direction: ContainerDirection) {
    onCue(interaction.review(direction, resource, grams) ? 'uiConfirm' : 'uiReject')
    onChange()
  }
  function finish(commit: boolean) {
    if (!pending) return
    if (commit) onCue(interaction.confirm() ? pending.direction === 'deposit' ? 'uiDeposit' : 'uiWithdraw' : 'uiReject')
    else interaction.discard()
    onChange()
    requestAnimationFrame(() => (pending.direction === 'deposit' ? deposit : withdrawal).current?.focus())
  }
  return <form className="fabricator-transfer" onSubmit={event => {
    event.preventDefault()
    if (pending && !blocked) finish(true)
  }}>
    <h3>Transfer ingredients</h3>
    <div className="container-fields">
      <label>Raw resource<select value={resource} onChange={event => { setResource(event.target.value); interaction.discard(); onChange() }}>
        {Object.entries(RESOURCE_CATALOG).map(([id, item]) => <option key={id} value={id}>{item.name}</option>)}
      </select></label>
      <label>Amount in grams<input value={grams} inputMode="numeric" aria-describedby={hint}
        onChange={event => { setGrams(event.target.value); interaction.discard(); onChange() }} /></label>
    </div>
    <p id={hint} className="container-note">Only unused ingredients can be returned. Transfers use exact whole grams.</p>
    {pending ? <div className="container-confirm">
      <p><strong>{directionLabel(pending.direction)}</strong></p>
      <p>{pending.grams} g ({kg(pending.grams)} kg) of {RESOURCE_CATALOG[pending.resourceId as keyof typeof RESOURCE_CATALOG].name}</p>
      <small>Nothing has moved yet.</small>
      <div className="container-actions">
        <Button ref={confirm} type="submit" disabledReason={blocked}>Confirm {pending.direction}</Button>
        <Button variant="secondary" onClick={() => finish(false)}>Cancel transfer</Button>
      </div>
    </div> : <div className="fabricator-directions">
      <div><strong>{directionLabel('deposit')}</strong><Button ref={deposit} disabledReason={blocked} onClick={() => review('deposit')}>Review deposit</Button></div>
      <div><strong>{directionLabel('withdraw')}</strong><Button ref={withdrawal} disabledReason={blocked} onClick={() => review('withdraw')}>Review withdrawal</Button></div>
    </div>}
  </form>
}
