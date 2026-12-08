import { useEffect, useId, useRef, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent } from 'react'
import { gearName } from './equipment.ts'
import { resourceInventoryUsage } from './resourceInventory.ts'
import { resourceStoreMass } from './resourceLedger.ts'
import { RESOURCE_CATALOG, type ResourceSession } from './resourceSession.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from './scoutResourceContainer.ts'
import { withdrawalCapacityError, type ContainerDirection, type ResourceContainerInteraction } from './resourceContainerInteraction.ts'
import type { InterfaceCue } from './audio/interfaceAudio.ts'
import { StatusMessage } from './ui/Feedback.tsx'
import { Button, EquipmentDialog } from './ui/primitives.tsx'
import './scoutStorage.css'

const titles = ['Scout Storage', 'Your Inventory'] as const
const kg = (grams: number) => grams / 1000
const breakpoint = '(max-width: 680px)'
function subscribeToWidth(change: () => void) {
  const query = window.matchMedia(breakpoint)
  query.addEventListener('change', change)
  return () => query.removeEventListener('change', change)
}
const narrowWidth = () => window.matchMedia(breakpoint).matches

type Transfer = {
  interaction: ResourceContainerInteraction
  onCue: (cue: InterfaceCue) => void
  onChange: () => void
}

type ResourceDrag = { side: number; resource: string; grams: number }

function reviewTransfer(transfer: Transfer, direction: ContainerDirection, resource: string, grams: number) {
  const { interaction } = transfer
  const accepted = interaction.review(direction, resource, String(grams))
  if (!accepted && interaction.opened && !interaction.session.error && (!Number.isSafeInteger(grams) || grams <= 0)) {
    interaction.message = 'Enter a positive kg amount with up to three decimal places.'
  }
  transfer.onCue(accepted ? 'uiConfirm' : 'uiReject')
  transfer.onChange()
}

function weight(used: number, capacity: number) {
  return used === capacity ? 'Weight full' : `${kg(capacity - used)} kg free`
}

export function ScoutStoragePanel({ session, transfer, onClose }: { session: ResourceSession; transfer?: Transfer; onClose: () => void }) {
  const narrow = useSyncExternalStore(subscribeToWidth, narrowWidth)
  const tabbed = narrow && !!transfer
  const [selectedSide, setSelectedSide] = useState(0)
  const [drag, setDrag] = useState<ResourceDrag | null>(null)
  const [limitedOffer, setLimitedOffer] = useState<boolean | null>(null)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const cardId = useId()
  const { inventory, stores } = session.snapshot
  const store = stores[SCOUT_RESOURCE_CONTAINER_ID]!
  const carried = resourceInventoryUsage(inventory, RESOURCE_CATALOG, session.itemCatalog)
  const stored = resourceStoreMass(store, RESOURCE_CATALOG)
  const interaction = transfer?.interaction
  const pending = interaction?.pending
  const canDrag = !!transfer && !tabbed && !pending && !session.error
  const activeDrag = canDrag ? drag : null
  const dragDeposit = activeDrag?.side === 1
  const destinationFree = dragDeposit ? store.capacityGrams - stored : inventory.capacityGrams - carried.grams
  const slotBlocked = activeDrag && !dragDeposit
    && !!withdrawalCapacityError(inventory, carried, activeDrag.resource, 0)
  const offeredGrams = activeDrag && !slotBlocked ? Math.min(activeDrag.grams, destinationFree) : 0

  function startDrag(event: DragEvent, item: ResourceDrag) {
    if (!canDrag) { event.preventDefault(); return }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-salimon-resource', item.resource)
    setDrag(item)
  }

  function dropResource(event: DragEvent, side: number) {
    if (!activeDrag || activeDrag.side === side || !offeredGrams || !transfer) return
    event.preventDefault()
    setDrag(null)
    if (event.dataTransfer.getData('application/x-salimon-resource') !== activeDrag.resource) return
    setLimitedOffer(offeredGrams < activeDrag.grams)
    reviewTransfer(transfer, dragDeposit ? 'deposit' : 'withdraw', activeDrag.resource, offeredGrams)
  }

  const phase = session.error || interaction?.failed ? 'error' : pending ? 'pending' : interaction?.message ? 'confirmation' : 'neutral'
  const state = phase === 'error' ? session.error ? 'Saving blocked · nothing moved' : 'Transfer rejected · nothing moved'
    : phase === 'pending' ? 'Pending review · not committed' : phase === 'confirmation' ? 'Transfer committed' : undefined

  function selectTab(event: KeyboardEvent<HTMLButtonElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - selectedSide
    setSelectedSide(next)
    tabs.current[next]?.focus()
  }

  return <div onKeyDownCapture={event => { if (event.key === 'Escape') setDrag(null) }} className={`expedition-ui resource-container scout-storage ${transfer ? 'scout-storage--transfer' : ''}`}>
    <EquipmentDialog open title={titles[0]} eyebrow="Scout / Cargo bay" onDismiss={onClose}
      status={state && <p className={`container-state container-state--${phase}`}>{state}</p>}
      feedback={transfer && <StatusMessage label="Container feedback" priority={phase === 'neutral' ? 'status' : phase}>
        {session.error || interaction?.message?.replace(/^Player /, 'Your Inventory ').replace(/^Container /, 'Scout Storage ') || ''}
      </StatusMessage>}>
      {tabbed && <div className="storage-tabs" role="tablist" aria-label="Transfer sides">
        {titles.map((title, index) => <button key={title} ref={node => { tabs.current[index] = node }}
          type="button" role="tab" id={`${cardId}-tab-${index}`} aria-controls={`${cardId}-side-${index}`}
          aria-selected={selectedSide === index} tabIndex={selectedSide === index ? 0 : -1}
          className="ui-button ui-button--secondary" onKeyDown={selectTab} onClick={() => setSelectedSide(index)}>{title}</button>)}
      </div>}
      <div className="storage-sides">
        {(transfer ? titles : [titles[0]]).map((title, side) => {
          const isPlayer = side === 1
          const quantities = isPlayer ? inventory.quantities : store.quantities
          const used = isPlayer ? carried.grams : stored
          const capacity = isPlayer ? inventory.capacityGrams : store.capacityGrams
          const items = isPlayer ? Object.entries(inventory.items) : []
          const gear = isPlayer ? inventory.equipment?.instances.filter(item => item.location.kind === 'inventory') ?? [] : []
          return <section key={title} id={`${cardId}-side-${side}`} hidden={tabbed && selectedSide !== side}
            role={tabbed ? 'tabpanel' : undefined} aria-label={transfer ? undefined : title} aria-labelledby={tabbed ? `${cardId}-tab-${side}` : transfer ? `${cardId}-title-${side}` : undefined}
            className={`ui-panel ui-panel--equipment storage-side ${isPlayer ? 'storage-side--player' : ''}`}
            data-drop-target={activeDrag && activeDrag.side !== side && offeredGrams > 0 ? true : undefined}
            onDragOver={event => {
              if (activeDrag && activeDrag.side !== side && offeredGrams > 0) {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
              }
            }}
            onDrop={event => dropResource(event, side)}>
            {transfer && <h3 id={`${cardId}-title-${side}`}><span aria-hidden="true" className="storage-icon">{isPlayer ? '▥' : '▤'}</span>{title}</h3>}
            <div className="storage-weight">
              <span>{!transfer && <span aria-hidden="true" className="storage-icon">▤ </span>}<span data-carried-capacity={isPlayer || undefined} data-container-capacity={!isPlayer || undefined}>{kg(used)} / {kg(capacity)} kg</span></span>
              <progress aria-label={`${title} weight`} aria-valuetext={`${kg(used)} / ${kg(capacity)} kg`} value={used} max={capacity} />
              <small>{weight(used, capacity)}{isPlayer && ` · ${carried.slots === inventory.capacitySlots ? 'Slots full' : `${carried.slots} / ${inventory.capacitySlots} slots`}`}</small>
            </div>
            {Object.keys(quantities).length || items.length || gear.length
              ? <ul className="storage-items" aria-label={`${title} items`}>
                {Object.entries(RESOURCE_CATALOG).filter(([id]) => quantities[id]).map(([id, entry]) => <li key={id} draggable={canDrag}
                  data-drag-source={activeDrag?.side === side && activeDrag.resource === id ? true : undefined}
                  onDragStart={event => startDrag(event, { side, resource: id, grams: quantities[id]! })}
                  onDragEnd={() => setDrag(null)}>
                  <span aria-hidden="true" className="storage-item-icon">{id === 'mineral' ? '◆' : '✿'}</span><span>{entry.name}</span>
                  <span><span data-carried-raw={isPlayer ? id : undefined} data-container-raw={isPlayer ? undefined : id}>{kg(quantities[id]!)}</span> kg</span>
                </li>)}
                {items.map(([id, count]) => <li key={id}><span aria-hidden="true" className="storage-item-icon">▧</span><span>{session.itemCatalog[id]?.name ?? id}</span><span>×{count}</span></li>)}
                {gear.map(item => <li key={item.id}><span aria-hidden="true" className="storage-item-icon">◈</span><span>{gearName(item.definitionId)}</span><span>Carried gear</span></li>)}
              </ul>
              : <p className="storage-empty">{isPlayer ? 'Inventory is empty.' : 'Storage is empty.'}</p>}
          </section>
        })}
      </div>
      {activeDrag && <p className="storage-drag-preview">
        <strong>{titles[activeDrag.side]} → {titles[1 - activeDrag.side]}</strong>
        <span>{kg(activeDrag.grams)} kg of {RESOURCE_CATALOG[activeDrag.resource as keyof typeof RESOURCE_CATALOG].name} · {kg(destinationFree)} kg free at destination</span>
        <span>{offeredGrams > 0 ? `${dragDeposit ? 'Store' : 'Take'}${offeredGrams < activeDrag.grams ? ' up to' : ''} ${kg(offeredGrams)} kg · ${kg(destinationFree - offeredGrams)} kg free after transfer` : slotBlocked ? 'Your Inventory slots are full' : 'Destination weight is full'}</span>
      </p>}
      {transfer && <StorageTransfer transfer={transfer} limitedOffer={limitedOffer} clearOffer={() => setLimitedOffer(null)} storageFree={store.capacityGrams - stored} inventoryFree={inventory.capacityGrams - carried.grams} />}
    </EquipmentDialog>
  </div>
}

function StorageTransfer({ transfer, storageFree, inventoryFree, limitedOffer, clearOffer }: {
  transfer: Transfer; storageFree: number; inventoryFree: number; limitedOffer: boolean | null; clearOffer: () => void
}) {
  const { interaction, onCue, onChange } = transfer
  const [resource, setResource] = useState('mineral')
  const [amount, setAmount] = useState('1')
  const hint = useId()
  const pending = interaction.pending
  const { inventory, stores } = interaction.session.snapshot
  const reviewedResource = pending?.resourceId ?? resource
  const carriedAmount = inventory.quantities[reviewedResource] ?? 0
  const storedAmount = stores[interaction.storeId]!.quantities[reviewedResource] ?? 0
  const confirm = useRef<HTMLButtonElement>(null)
  const storeButton = useRef<HTMLButtonElement>(null)
  const takeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (pending) confirm.current?.focus() }, [pending])

  function review(direction: ContainerDirection) {
    const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(amount.trim())
    const grams = match ? Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0')) : 0
    clearOffer()
    reviewTransfer(transfer, direction, resource, grams)
  }
  function finish(commit: boolean) {
    if (!pending) return
    clearOffer()
    if (commit) onCue(interaction.confirm() ? pending.direction === 'deposit' ? 'uiDeposit' : 'uiWithdraw' : 'uiReject')
    else interaction.discard()
    onChange()
    requestAnimationFrame(() => (pending.direction === 'deposit' ? storeButton : takeButton).current?.focus())
  }
  const savingBlocked = interaction.session.error ? 'Saving is blocked. Close and reload to inspect the saved expedition.' : undefined
  return <form className="storage-transfer" onSubmit={event => { event.preventDefault(); if (pending && !savingBlocked) finish(true) }}>
    <div className="container-fields">
      <label>Raw resource<select value={resource} onChange={event => { setResource(event.target.value); interaction.discard(); onChange() }}>
        {Object.entries(RESOURCE_CATALOG).map(([id, info]) => <option key={id} value={id}>{info.name}</option>)}
      </select></label>
      <label>Amount in kg<input value={amount} inputMode="decimal" aria-describedby={hint}
        onChange={event => { setAmount(event.target.value); interaction.discard(); onChange() }} /></label>
    </div>
    <p id={hint} className="container-note">Enter a positive kg amount with up to three decimal places. Only raw resources can move here.</p>
    {pending ? <div className="container-confirm">
      <p className="container-note">Pending draft · nothing has moved yet</p>
      <p><strong>{limitedOffer && (pending.direction === 'deposit' ? 'Store up to ' : 'Take up to ')}{kg(pending.grams)} kg</strong> of {RESOURCE_CATALOG[pending.resourceId as keyof typeof RESOURCE_CATALOG].name}</p>
      <p>{pending.direction === 'deposit' ? 'Your Inventory → Scout Storage' : 'Scout Storage → Your Inventory'}</p>
      <small>{kg(pending.direction === 'deposit' ? carriedAmount : storedAmount)} kg available · {kg(pending.direction === 'deposit' ? storageFree : inventoryFree)} kg free at destination{limitedOffer !== null && ` · ${kg(Math.max(0, (pending.direction === 'deposit' ? storageFree : inventoryFree) - pending.grams))} kg free after transfer`}</small>
      <div className="container-actions"><Button ref={confirm} type="submit" disabledReason={savingBlocked}>Confirm {pending.direction === 'deposit' ? 'store' : 'take'}</Button>
        <Button variant="secondary" onClick={() => finish(false)}>Cancel transfer</Button></div>
    </div> : <div className="storage-directions">
      <div><span>Your Inventory → Scout Storage</span><small>{kg(carriedAmount)} kg available · {kg(storageFree)} kg free at destination</small><Button ref={storeButton} disabledReason={savingBlocked} onClick={() => review('deposit')}>Store</Button></div>
      <div><span>Scout Storage → Your Inventory</span><small>{kg(storedAmount)} kg available · {kg(inventoryFree)} kg free at destination</small><Button ref={takeButton} disabledReason={savingBlocked} onClick={() => review('withdraw')}>Take</Button></div>
    </div>}
  </form>
}
