import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { usage, type ItemCatalog, type Location, type Selection } from '../itemInventory/ledger.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { durabilityText } from '../online/cargo.ts'
import { EquipmentTransferDialog, useEquipmentTransferNarrow } from './EquipmentTransferDialog.tsx'
import { StatusMessage } from './Feedback.tsx'
import { useDismissLayer } from './interaction.ts'
import { itemIcon } from './itemIcons.tsx'
import { Capacity, PanelRow, PanelRows } from './panels.tsx'
import { Button, Dialog } from './primitives.tsx'
import './wholeItemStorage.css'

interface Props {
  mode: 'inspect' | 'transfer' | null
  title: string
  eyebrow: string
  catalog: ItemCatalog
  player: Location
  cabinet: Location
  /** The whole load of a side, where it holds more than the listed items: worn gear or installed modules. */
  playerUsage?: { grams: number; slots: number }
  cabinetUsage?: { grams: number; slots: number }
  /** What is installed in a listed piece of gear, and moves with it. */
  gearParts?(id: string): readonly string[]
  confirmTransfers?: boolean
  /** Why nothing can move now. The contents stay readable. */
  blockedReason?: string
  feedback: ReactNode
  actions?: ReactNode
  /** Shown below the stored items. */
  cabinetDetails?: ReactNode
  onDismiss(): void
  onTransfer(source: string, destination: string, selection: Selection): void
}

const dragType = 'application/x-salimon-whole-stock'
type StockDrag = { source: string; itemId: string; nonce: string }
type Draft = { source: string; destination: string; selection: Selection; observed: string }

type Load = NonNullable<Props['playerUsage']>
const loadOf = (catalog: ItemCatalog, side: Location, shown?: Load): Load => {
  if (shown) return shown
  const { grams, slots } = usage(catalog, side)
  return { grams: Number(grams), slots: Number(slots) }
}

const nameOf = (catalog: ItemCatalog, id: string) => catalog.get(id).name ?? id
const countOf = (side: Location, itemId: string) => side.counts.find(entry => entry.itemId === itemId)?.count ?? 0

/** What a side holds after it gets a selection. */
function loadAfter(catalog: ItemCatalog, to: Location, load: Load, itemId: string, count: number, parts: readonly string[] = []): Load {
  const { unitGrams, stackLimit, unique } = catalog.get(itemId), held = countOf(to, itemId)
  return { grams: load.grams + count * unitGrams + parts.reduce((sum, id) => sum + catalog.get(id).unitGrams, 0),
    slots: load.slots + (unique ? count : Math.ceil((held + count) / stackLimit) - Math.ceil(held / stackLimit)) }
}

/** How many whole items of one kind a side still takes. */
function roomFor(catalog: ItemCatalog, to: Location, load: Load, itemId: string) {
  const { unitGrams, stackLimit } = catalog.get(itemId), held = countOf(to, itemId)
  const slotRoom = (to.capacity.slots - load.slots + Math.ceil(held / stackLimit)) * stackLimit - held
  return Math.max(0, Math.min(slotRoom, Math.floor((to.capacity.grams - load.grams) / unitGrams)))
}
const fits = ({ capacity }: Location, { grams, slots }: Load) => grams <= capacity.grams && slots <= capacity.slots

function WholeItemStock({ catalog, side, load, label, other, otherLoad, verb, blocked, gearParts, onDragStock, onEndDrag, onTransfer }: {
  catalog: ItemCatalog
  side: Location
  load: Load
  label: string
  other?: Location
  otherLoad?: Load
  verb?: 'Store' | 'Take'
  blocked?: boolean
  gearParts?: Props['gearParts']
  onDragStock?(event: DragEvent, id: string): void
  onEndDrag?(): void
  onTransfer?: Props['onTransfer']
}) {
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const move = (selection: Selection) => { if (other) onTransfer?.(side.id, other.id, selection) }
  return <>
    <Capacity label={`${label} weight`} {...load} capacityGrams={side.capacity.grams} capacitySlots={side.capacity.slots} />
    {!side.counts.length && !side.instances.length ? <p>No items.</p> : <PanelRows label={`${label} items`}>
      {side.counts.map(({ itemId, count: held }) => {
        const name = nameOf(catalog, itemId), { unitGrams } = catalog.get(itemId)
        const amount = amounts[itemId] ?? '1', count = Number(amount)
        const setAmount = (value: string) => setAmounts({ ...amounts, [itemId]: value })
        const room = other && otherLoad ? roomFor(catalog, other, otherLoad, itemId) : 0, most = Math.min(held, room)
        const valid = /^[1-9][0-9]*$/.test(amount) && count <= held
        const denial = !valid ? `Enter a whole number from 1 to ${held}.` : !room ? 'There is no room for this.' : count > room ? `Only ${room} fit.` : undefined
        return <PanelRow key={itemId} icon={itemIcon(itemId)} name={name} value={`×${held}`}
          detail={`${formatCargoKilograms(unitGrams)} kg each · ${formatCargoKilograms(held * unitGrams)} kg`}
          drag={{ draggable: !!onDragStock, onDragStart: event => onDragStock?.(event, itemId), onDragEnd: onEndDrag }}>
          {other && <>
            <input className="whole-item-amount" type="text" inputMode="numeric" aria-label={`${name} quantity`} value={amount} onChange={event => setAmount(event.target.value)} />
            <Button variant="secondary" aria-label={`Max ${name}`} unavailable={blocked || !most} onClick={() => setAmount(String(most))}>Max</Button>
            <Button aria-label={[verb, valid && count, name].filter(Boolean).join(' ')} unavailable={blocked} disabledReason={denial}
              onClick={() => move({ itemId, count })}>{verb}{valid && ` ${count}`}</Button>
          </>}
        </PanelRow>
      })}
      {side.instances.map(item => {
        const name = nameOf(catalog, item.itemId), parts = gearParts?.(item.id) ?? []
        const { grams } = loadAfter(catalog, side, { grams: 0, slots: 0 }, item.itemId, 1, parts)
        const full = other && otherLoad && !fits(other, loadAfter(catalog, other, otherLoad, item.itemId, 1, parts))
        return <PanelRow key={item.id} icon={itemIcon(item.itemId)} name={name}
          detail={<>Condition {durabilityText(item.condition)} · {formatCargoKilograms(grams)} kg{parts.length > 0 && <><br />With {parts.map(id => nameOf(catalog, id)).join(' and ')}</>}</>}>
          {other && <Button aria-label={`${verb} ${name}`} unavailable={blocked} disabledReason={full ? 'There is no room for this.' : undefined}
            onClick={() => move({ instanceId: item.id })}>{verb}</Button>}
        </PanelRow>
      })}
    </PanelRows>}
  </>
}

export function WholeItemStorageDialog({ mode, title, eyebrow, catalog, player, cabinet, playerUsage, cabinetUsage, gearParts,
  confirmTransfers, blockedReason, feedback, actions, cabinetDetails, onDismiss, onTransfer }: Props) {
  const narrow = useEquipmentTransferNarrow()
  const blocked = blockedReason !== undefined
  const [draft, setDraft] = useState<Draft | null>(null)
  const [drag, setDrag] = useState<StockDrag | null>(null)
  const gesture = useRef<StockDrag | null>(null)
  const confirm = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const [message, setMessage] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const observed = JSON.stringify([player, cabinet, playerUsage, cabinetUsage])
  useEffect(() => { if (draft) confirm.current?.focus() }, [draft])
  useEffect(() => setMessage(''), [observed])
  // The row that had the focus is gone once its last item moved.
  useEffect(() => { if (document.activeElement === document.body) root.current?.querySelector<HTMLElement>('dialog[open]')?.focus() }, [observed])

  const clearDrag = () => { gesture.current = null; setDrag(null) }
  const cancelDraft = () => { setDraft(null); trigger.current?.focus() }
  // Escape drops a draft or a drag first, and closes the dialog after that.
  useDismissLayer(!!draft || !!drag, () => { clearDrag(); if (draft) cancelDraft() }, true)
  const close = () => { clearDrag(); setDraft(null); setMessage(''); onDismiss() }
  const review: Props['onTransfer'] = (source, destination, selection) => {
    setMessage('')
    if (!confirmTransfers) { onTransfer(source, destination, selection); return }
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setDraft({ source, destination, selection, observed })
  }
  const activeDrag = !narrow && !blocked && mode === 'transfer' && !draft ? drag : null
  const source = activeDrag?.source === player.id ? player : cabinet
  const target = source === player ? cabinet : player
  const sourceStack = activeDrag ? source.counts.find(entry => entry.itemId === activeDrag.itemId) : undefined
  const loads = { player: loadOf(catalog, player, playerUsage), cabinet: loadOf(catalog, cabinet, cabinetUsage) }
  const targetLoad = target === player ? loads.player : loads.cabinet
  const offered = sourceStack ? Math.min(sourceStack.count, roomFor(catalog, target, targetLoad, sourceStack.itemId)) : 0
  const start = (side: Location) => (event: DragEvent, itemId: string) => {
    if (narrow || blocked || draft || mode !== 'transfer') { event.preventDefault(); return }
    const current = { source: side.id, itemId, nonce: crypto.randomUUID() }
    event.dataTransfer.setData(dragType, current.nonce)
    event.dataTransfer.effectAllowed = 'move'
    gesture.current = current
    setDrag(current)
  }
  const drop = (side: Location) => {
    const eligible = !!activeDrag && target === side && offered > 0
    return {
      'data-drop-target': eligible || undefined,
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!eligible || !event.dataTransfer.types.includes(dragType)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (!eligible || !activeDrag || gesture.current !== activeDrag) return
        clearDrag()
        if (event.dataTransfer.getData(dragType) !== activeDrag.nonce) return
        event.preventDefault()
        review(activeDrag.source, side.id, { itemId: activeDrag.itemId, count: offered })
      },
    }
  }
  const label = (id: string) => id === player.id ? 'Your Inventory' : title
  /** What moves, and what the other side holds then. */
  const summary = (from: string, itemId: string, count: number, parts: readonly string[] = []) => {
    const [to, load] = from === player.id ? [cabinet, loads.cabinet] : [player, loads.player]
    const after = loadAfter(catalog, to, load, itemId, count, parts)
    return <>
      <p><strong>{label(from)} → {label(to.id)}</strong></p>
      <p>{count} × {nameOf(catalog, itemId)} · {formatCargoKilograms(after.grams - load.grams)} kg</p>
      <p className="transfer-after">{label(to.id)} then holds {formatCargoKilograms(after.grams)} / {formatCargoKilograms(to.capacity.grams)} kg in {after.slots} / {to.capacity.slots} slots.</p>
    </>
  }
  function draftSummary({ source: from, selection }: Draft) {
    if ('itemId' in selection) return summary(from, selection.itemId, selection.count)
    const gear = (from === player.id ? player : cabinet).instances.find(({ id }) => id === selection.instanceId)
    return gear ? summary(from, gear.itemId, 1, gearParts?.(gear.id)) : <p>This item is not here any more.</p>
  }
  const draggable = confirmTransfers && !narrow && !blocked && !draft
  return <div ref={root}>
    <Dialog open={mode === 'inspect'} title={title} onDismiss={close}>
      <WholeItemStock catalog={catalog} side={cabinet} load={loads.cabinet} label="Stored" gearParts={gearParts} />
    </Dialog>
    <EquipmentTransferDialog wide open={mode === 'transfer'} title={title} eyebrow={eyebrow}
      onDismiss={close} actions={actions} feedback={<>{message && <StatusMessage>{message}</StatusMessage>}{typeof feedback === 'string' ? feedback && <span role="status">{feedback}</span> : feedback}</>}
      moduleDropTarget={drop(cabinet)} inventoryDropTarget={drop(player)}
      moduleContent={<><WholeItemStock catalog={catalog} side={cabinet} load={loads.cabinet} label="Stored" other={player} otherLoad={loads.player} verb="Take" blocked={blocked}
        gearParts={gearParts} onTransfer={review} onDragStock={draggable ? start(cabinet) : undefined} onEndDrag={clearDrag} />{cabinetDetails}</>}
      inventoryContent={<WholeItemStock catalog={catalog} side={player} load={loads.player} label="Carried" other={cabinet} otherLoad={loads.cabinet} verb="Store" blocked={blocked}
        gearParts={gearParts} onTransfer={review} onDragStock={draggable ? start(player) : undefined} onEndDrag={clearDrag} />}>
      {activeDrag && sourceStack && <div className="transfer-review">
        {offered > 0 ? summary(source.id, sourceStack.itemId, offered) : <p>{label(target.id)} has no room for a whole item.</p>}
      </div>}
      {draft && <div className="transfer-review" role="group" aria-label="Review the transfer">
        {draftSummary(draft)}
        <div className="ui-row-actions">
          <Button variant="mechanical" ref={confirm} unavailable={blocked} onClick={() => {
            cancelDraft()
            if (draft.observed !== observed) { setMessage('Cargo changed. Review a new transfer.'); return }
            onTransfer(draft.source, draft.destination, draft.selection)
          }}>{draft.source === player.id ? 'Confirm store' : 'Confirm take'}</Button>
          <Button variant="secondary" onClick={cancelDraft}>Cancel transfer</Button>
        </div>
      </div>}
    </EquipmentTransferDialog>
  </div>
}
