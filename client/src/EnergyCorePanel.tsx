import { scoutFuelCatalog } from './scoutCountedFuel.ts'
import type { FuelTransfer as QueueCommand } from './coreFuelQueue.ts'
import { useEffect, useId, useRef, useState } from 'react'
import { gearName } from './equipment.ts'
import type { InterfaceCue } from './audio/interfaceAudio.ts'
import type { ContainerDirection, ResourceContainerInteraction } from './resourceContainerInteraction.ts'
import { resourceInventoryUsage } from './resourceInventory.ts'
import { resourceStoreMass } from './resourceLedger.ts'
import { RESOURCE_CATALOG, type ResourceSession } from './resourceSession.ts'
import { CORE_MAX_WATTS, CORE_YIELD_J, SCOUT_CORE_FUEL_ID } from './scoutEnergyCore.ts'
import { EquipmentTransferDialog } from './ui/EquipmentTransferDialog.tsx'
import { StatusMessage } from './ui/Feedback.tsx'
import { Button, EquipmentDialog, Progress } from './ui/primitives.tsx'
import './energyCorePanel.css'

const fuelTypes = Object.entries(RESOURCE_CATALOG).filter(([id]) => Object.hasOwn(CORE_YIELD_J, id))
const kg = (grams: number) => grams / 1000
const energyReading = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const directionLabel = (direction: ContainerDirection) => direction === 'deposit'
  ? 'Your Inventory → Energy Core' : 'Energy Core → Your Inventory'

type FuelTransfer = {
  interaction: ResourceContainerInteraction
  onCue: (cue: InterfaceCue) => void
  onChange: () => void
}

export function EnergyCorePanel({ session, transfer, onClose }: { session: ResourceSession; transfer?: FuelTransfer; onClose: () => void }) {
  if (session.snapshot.coreFuel) return <CountedCorePanel session={session} transfer={transfer} onClose={onClose} />
  const { core, stores } = session.snapshot
  const fuel = stores[SCOUT_CORE_FUEL_ID]!
  const grams = resourceStoreMass(fuel, RESOURCE_CATALOG)
  const eligible = fuelTypes.filter(([id]) => (fuel.quantities[id] ?? 0) > 0)
  const canFit = eligible.some(([id]) => core.capacityJ * 60 - core.reserveJ60 >= CORE_YIELD_J[id]! * 60)
  const outage = core.reserveJ60 === 0 && eligible.length === 0
  const operating = session.error ? 'Saving blocked · processing stopped'
    : outage ? 'Outage · no energy reserve or eligible fuel. Add fuel.'
    : core.reserveJ60 === core.capacityJ * 60 ? 'Reserve full · conversion waiting for energy use'
    : canFit ? 'Processing · converting eligible fuel'
    : eligible.length ? 'Idle · waiting for energy reserve space'
    : 'Fuel empty · reserve available. Add eligible fuel.'
  const lastTick = session.corePowerTick !== null
  const module = <>
    <section aria-label="Core telemetry" className="core-telemetry">
      <StatusMessage label="Core operating status" priority={session.error || outage ? 'error' : 'status'}>{operating}</StatusMessage>
      <div className="core-readouts">
        <p data-core-generation>Generation: {lastTick ? `${session.corePower.generatedJ * 60} W · last committed tick` : '— W · awaiting simulation tick'}</p>
        <p data-core-consumption>Consumption: {lastTick ? `${session.corePower.drawnJ60} W · last committed tick` : '— W · awaiting simulation tick'}</p>
      </div>
      <p data-core-reserve>Energy reserve: {core.reserveJ60 / 60} / {core.capacityJ} J</p>
      <progress aria-label="Energy reserve" value={core.reserveJ60} max={core.capacityJ * 60}
        aria-valuetext={`${core.reserveJ60 / 60} / ${core.capacityJ} J`} />
      <small>{CORE_MAX_WATTS.toLocaleString('en-US')} W conversion budget · Consumer: {lastTick ? session.corePower.consumer : 'awaiting tick'}</small>
      {session.corePower.consumer === 'insufficient-power' && <StatusMessage priority="error" label="Power warning">Insufficient reserve · consumer paused.</StatusMessage>}
    </section>
    <section aria-label="Fuel reserve" className="core-fuel">
      <h3>Unconverted fuel reserve</h3>
      <strong data-container-capacity>{kg(grams)} / {kg(fuel.capacityGrams)} kg</strong>
      <progress aria-label="Fuel reserve weight" value={grams} max={fuel.capacityGrams}
        aria-valuetext={`${kg(grams)} / ${kg(fuel.capacityGrams)} kg`} />
      {grams === fuel.capacityGrams && <StatusMessage label="Fuel warning">Fuel buffer full · retrieve unused fuel or wait for conversion.</StatusMessage>}
      <ul className="core-materials">{fuelTypes.map(([id, item]) => <li key={id}>
        <span>{item.name} <small>· {CORE_YIELD_J[id]} J/g</small></span>
        <span data-container-raw={id}>{fuel.quantities[id] ?? 0} g / {kg(fuel.quantities[id] ?? 0)} kg</span>
      </li>)}</ul>
    </section>
  </>
  const common = { open: true, title: 'Energy Core', eyebrow: 'Scout / Power conversion', onDismiss: onClose }
  if (!transfer) return <div className="expedition-ui resource-container energy-core">
    <EquipmentDialog {...common}>{module}</EquipmentDialog>
  </div>

  const { interaction } = transfer
  const pending = interaction.pending
  const tone = interaction.failed || session.error ? 'error' : pending ? 'pending' : interaction.message ? 'confirmation' : 'neutral'
  return <div className="expedition-ui resource-container energy-core">
    <EquipmentTransferDialog {...common} moduleContent={module} inventoryContent={<CoreInventory session={session} />}
      status={tone !== 'neutral' && <p className={`container-state container-state--${tone}`}>
        {tone === 'error' ? session.error ? 'Saving blocked · nothing moved' : 'Transfer rejected · nothing moved'
          : pending ? 'Pending review · not committed' : 'Transfer committed'}
      </p>}
      feedback={<StatusMessage label="Container feedback" priority={tone === 'neutral' ? 'status' : tone}>{session.error || interaction.message}</StatusMessage>}>
      <CoreFuelTransfer transfer={transfer} />
    </EquipmentTransferDialog>
  </div>
}

function CountedCorePanel({ session, transfer, onClose }: { session: ResourceSession; transfer?: FuelTransfer; onClose: () => void }) {
  const [itemId, setItemId] = useState('mineral')
  const [message, setMessage] = useState('')
  const { core, coreFuel } = session.snapshot
  const catalog = scoutFuelCatalog(session.itemCatalog)
  const queue = coreFuel!
  const action = (command: Omit<Extract<QueueCommand, { kind: 'load' }>, 'revision'> | Omit<Extract<QueueCommand, { kind: 'take' }>, 'revision'>) => {
    if (!transfer) return
    transfer.interaction.synchronize(session.world)
    if (!transfer.interaction.opened) return
    const ok = session.changeCoreFuel({ ...command, revision: session.snapshot.revision })
    setMessage(ok ? command.kind === 'load' ? 'Fuel item loaded.' : 'Waiting fuel returned.' : session.error || session.feedback)
    transfer.onCue(ok ? 'uiConfirm' : 'uiReject')
    transfer.onChange()
  }
  const reserveFull = core.reserveJ60 === core.capacityJ * 60
  const module = <section className="core-telemetry" aria-label="Core fuel positions">
    <div data-core-reserve><EnergyProgress label="Energy reserve" value={core.reserveJ60 / 60} max={core.capacityJ} /></div>
    {reserveFull && <StatusMessage>Reserve full · conversion paused</StatusMessage>}
    <p>{CORE_MAX_WATTS.toLocaleString('en-US')} W maximum generation · {queue.filter(Boolean).length} / {queue.length} occupied</p>
    {transfer && <label>Fuel item<select value={itemId} onChange={event => setItemId(event.target.value)}>
      {fuelTypes.map(([id, fuel]) => <option key={id} value={id}>{fuel.name} · {catalog.get(id).yieldJoules!.toLocaleString('en-US')} J/item</option>)}
    </select></label>}
    <ol className="core-materials">{queue.map((fuel, slot) => {
      if (!fuel) return <li key={slot}>Empty{transfer && <Button
        disabledReason={session.error || (!session.snapshot.inventory.items[itemId] ? 'No carried unit of this item.' : undefined)}
        onClick={() => action({ kind: 'load', itemId, slot })}>Load position {slot + 1}</Button>}</li>
      const name = session.itemCatalog[fuel.itemId]!.name
      return <li key={slot}><span>{name} · {fuel.generatedJ60 ? 'Active' : 'Waiting'}</span>
        {fuel.generatedJ60 > 0n
          ? <EnergyProgress label={`Position ${slot + 1} conversion`} value={Number(fuel.generatedJ60) / 60} max={catalog.get(fuel.itemId).yieldJoules!} />
          : transfer && <Button disabledReason={session.error || undefined} onClick={() => action({ kind: 'take', slot })}>Withdraw position {slot + 1}</Button>}
      </li>
    })}</ol>
  </section>
  const common = { open: true, title: 'Energy Core', eyebrow: 'Scout / Power conversion', onDismiss: onClose }
  return <div className="expedition-ui resource-container energy-core">{transfer
    ? <EquipmentTransferDialog {...common} moduleContent={module} inventoryContent={<CoreInventory session={session} />}
        feedback={<StatusMessage>{session.error || message}</StatusMessage>}>{null}</EquipmentTransferDialog>
    : <EquipmentDialog {...common}>{module}</EquipmentDialog>}</div>
}

function EnergyProgress({ label, value, max }: { label: string; value: number; max: number }) {
  const reading = `${energyReading.format(value)} / ${energyReading.format(max)} J`
  return <div className="ui-meter"><span>{label}: {reading}</span>
    <progress aria-label={label} value={value} max={max} aria-valuetext={reading} />
  </div>
}

function CoreInventory({ session }: { session: ResourceSession }) {
  const inventory = session.snapshot.inventory
  const used = resourceInventoryUsage(inventory, RESOURCE_CATALOG, session.itemCatalog)
  const cargo = inventory.equipment?.instances.filter(item => item.location.kind === 'inventory') ?? []
  return <div className="core-inventory">
    <strong data-carried-capacity>{kg(used.grams)} / {kg(inventory.capacityGrams)} kg</strong>
    <Progress label="Carried weight" value={kg(used.grams)} max={kg(inventory.capacityGrams)} unit="kg" />
    <small>{used.slots} / {inventory.capacitySlots} slots · {kg(inventory.capacityGrams - used.grams)} kg free</small>
    <h3>Eligible fuel</h3>
    <ul className="core-materials">{fuelTypes.map(([id, item]) => <li key={id}><span>{item.name}</span>
      <span data-carried-raw={id}>{session.snapshot.coreFuel ? `×${inventory.items[id] ?? 0}` : `${kg(session.materialGrams(id))} kg`}</span></li>)}</ul>
    <h3>Other cargo <small>· not fuel</small></h3>
    <ul className="core-materials">
      {Object.entries(RESOURCE_CATALOG).filter(([id]) => !Object.hasOwn(CORE_YIELD_J, id) && session.materialGrams(id))
        .map(([id, item]) => <li key={id}>{item.name}<span>{kg(session.materialGrams(id))} kg</span></li>)}
      {Object.entries(inventory.items).filter(([id]) => !Object.hasOwn(RESOURCE_CATALOG, id)).map(([id, count]) => <li key={id}>{session.itemCatalog[id]?.name ?? id}<span>×{count}</span></li>)}
      {cargo.map(item => <li key={item.id}>{gearName(item.definitionId)}<span>Carried gear</span></li>)}
    </ul>
    <p className="container-note">Installed equipment stays with the suit.</p>
  </div>
}

function CoreFuelTransfer({ transfer: { interaction, onCue, onChange } }: { transfer: FuelTransfer }) {
  const [resourceId, setResourceId] = useState(fuelTypes[0]![0])
  const [amount, setAmount] = useState('1000')
  const hint = useId()
  const confirm = useRef<HTMLButtonElement>(null)
  const deposit = useRef<HTMLButtonElement>(null)
  const withdrawal = useRef<HTMLButtonElement>(null)
  const { session, pending } = interaction
  const selected = pending?.resourceId ?? resourceId
  const inventory = session.snapshot.inventory
  const fuel = session.snapshot.stores[interaction.storeId]!
  const carried = resourceInventoryUsage(inventory, RESOURCE_CATALOG, session.itemCatalog)
  const fuelFree = fuel.capacityGrams - interaction.bufferGrams
  const carryFree = inventory.capacityGrams - carried.grams
  const blocked = session.error ? 'Saving is blocked. Reload after resolving storage access.' : undefined
  useEffect(() => { if (pending) confirm.current?.focus() }, [pending])
  function review(direction: ContainerDirection) {
    onCue(interaction.review(direction, resourceId, amount) ? 'uiConfirm' : 'uiReject')
    onChange()
  }
  function finish(commit: boolean) {
    if (!pending) return
    if (commit) onCue(interaction.confirm() ? pending.direction === 'deposit' ? 'uiDeposit' : 'uiWithdraw' : 'uiReject')
    else interaction.discard()
    onChange()
    requestAnimationFrame(() => (pending.direction === 'deposit' ? deposit : withdrawal).current?.focus())
  }
  return <form className="core-transfer" onSubmit={event => { event.preventDefault(); if (pending && !blocked) finish(true) }}>
    <div className="container-fields">
      <label>Eligible fuel<select value={resourceId} onChange={event => { setResourceId(event.target.value); interaction.discard(); onChange() }}>
        {fuelTypes.map(([id, item]) => <option key={id} value={id}>{item.name}</option>)}
      </select></label>
      <label>Amount in grams<input value={amount} inputMode="numeric" aria-describedby={hint}
        onChange={event => { setAmount(event.target.value); interaction.discard(); onChange() }} /></label>
    </div>
    <p id={hint} className="container-note">1,000 g = 1 kg. Only unused fuel can be retrieved. Conversion continues during review.</p>
    {pending ? <div className="container-confirm">
      <p><strong>{directionLabel(pending.direction)}</strong></p>
      <p>{pending.grams} g ({kg(pending.grams)} kg) of {RESOURCE_CATALOG[pending.resourceId as keyof typeof RESOURCE_CATALOG].name}</p>
      <small>Nothing has moved yet. Confirmation rechecks the exact amount.</small>
      <div className="container-actions"><Button ref={confirm} type="submit" disabledReason={blocked}>Confirm {pending.direction}</Button>
        <Button variant="secondary" onClick={() => finish(false)}>Cancel transfer</Button></div>
    </div> : <div className="core-readouts core-directions">
      <div><strong>{directionLabel('deposit')}</strong><small>{kg(session.materialGrams(selected))} kg available · {kg(fuelFree)} kg free at Core</small>
        <Button ref={deposit} disabledReason={blocked} onClick={() => review('deposit')}>Review deposit</Button></div>
      <div><strong>{directionLabel('withdraw')}</strong><small>{kg(fuel.quantities[selected] ?? 0)} kg unused · {kg(carryFree)} kg free in inventory</small>
        <Button ref={withdrawal} disabledReason={blocked} onClick={() => review('withdraw')}>Review withdrawal</Button></div>
    </div>}
  </form>
}
