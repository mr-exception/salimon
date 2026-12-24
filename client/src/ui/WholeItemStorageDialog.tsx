import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { usage, type ItemCatalog, type Location, type Selection } from '../itemInventory/ledger.ts'
import { EquipmentTransferDialog, useEquipmentTransferNarrow } from './EquipmentTransferDialog.tsx'
import { Dialog } from './primitives.tsx'
import './wholeItemStorage.css'

interface Props {
  mode: 'inspect' | 'transfer' | null
  title: string
  eyebrow: string
  catalog: ItemCatalog
  player: Location
  cabinet: Location
  playerUsage?: { grams: number; slots: number }
  cabinetAttachedGrams?: number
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

function WholeItemStock({ catalog, side, other, verb, blocked, shownUsage, attachedGrams = 0, onDragStock, onEndDrag, onTransfer }: {
  catalog: ItemCatalog
  side: Location
  other?: Location
  verb?: 'Store' | 'Take'
  blocked?: boolean
  shownUsage?: Props['playerUsage']
  attachedGrams?: number
  onDragStock?(event: DragEvent, id: string): void
  onEndDrag?(): void
  onTransfer?: Props['onTransfer']
}) {
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const balance = shownUsage ?? usage(catalog, side)
  const move = (selection: Selection) => { if (other) onTransfer?.(side.id, other.id, selection) }
  return <>
    <p className="whole-item-meters">{String(BigInt(balance.grams) + BigInt(attachedGrams))} / {side.capacity.grams} g · {String(balance.slots)} / {side.capacity.slots} slots</p>
    {!side.counts.length && !side.instances.length && <p>No items.</p>}
    <ul className="whole-item-stock">
      {side.counts.map(item => {
        const label = catalog.get(item.itemId).name ?? item.itemId
        const amount = amounts[item.itemId] ?? '1'
        const count = Number(amount)
        const valid = /^[1-9][0-9]*$/.test(amount) && Number.isSafeInteger(count) && count <= item.count
        return <li key={item.itemId} draggable={!!onDragStock} onDragStart={event => onDragStock?.(event, item.itemId)} onDragEnd={onEndDrag}>
          <span>{label} × {item.count}</span>
          {other && <>
            <label>{label} quantity <input type="text" inputMode="numeric" value={amount}
              onChange={event => setAmounts({ ...amounts, [item.itemId]: event.target.value })} /></label>
            <button className="ui-button" disabled={!valid || blocked} onClick={() => move({ itemId: item.itemId, count })}>
              {verb} {valid ? count : ''} {label}
            </button>
          </>}
        </li>
      })}
      {side.instances.map(item => <li key={item.id}>
        <span>{catalog.get(item.itemId).name ?? item.itemId} · condition {item.condition}</span>
        {other && <button className="ui-button" disabled={blocked} onClick={() => move({ instanceId: item.id })}>{verb} {catalog.get(item.itemId).name ?? item.itemId}</button>}
      </li>)}
    </ul>
  </>
}

export function WholeItemStorageDialog({ mode, title, eyebrow, catalog, player, cabinet, playerUsage, cabinetAttachedGrams = 0,
  confirmTransfers, blockedReason, feedback, actions, cabinetDetails, onDismiss, onTransfer }: Props) {
  const narrow = useEquipmentTransferNarrow()
  const blocked = blockedReason !== undefined
  const [draft, setDraft] = useState<Draft | null>(null)
  const [drag, setDrag] = useState<StockDrag | null>(null)
  const gesture = useRef<StockDrag | null>(null)
  const confirm = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const [message, setMessage] = useState('')
  const observed = JSON.stringify([player, cabinet, playerUsage, cabinetAttachedGrams])
  useEffect(() => { if (draft) confirm.current?.focus() }, [draft])

  const clearDrag = () => { gesture.current = null; setDrag(null) }
  const cancelDraft = () => { setDraft(null); trigger.current?.focus() }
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
  const destUsage = target === player && playerUsage ? playerUsage : usage(catalog, target)
  const freeGrams = BigInt(target.capacity.grams) - BigInt(destUsage.grams) - BigInt(target === cabinet ? cabinetAttachedGrams : 0)
  let offered = 0
  let massAfter = freeGrams
  if (sourceStack) {
    const item = catalog.get(sourceStack.itemId)
    const limit = BigInt(item.stackLimit), unit = BigInt(item.unitGrams)
    const present = BigInt(target.counts.find(entry => entry.itemId === sourceStack.itemId)?.count ?? 0)
    const freeSlots = BigInt(target.capacity.slots) - BigInt(destUsage.slots)
    const slotRoom = (freeSlots + (present + limit - 1n) / limit) * limit - present
    const weightRoom = freeGrams / unit
    // The offer is no larger than the already-validated source count.
    offered = Number([BigInt(sourceStack.count), slotRoom, weightRoom].reduce((a, b) => a < b ? a : b))
    massAfter -= BigInt(Math.max(0, offered)) * unit
  }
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
  const draftItem = draft && ('itemId' in draft.selection ? draft.selection.itemId
    : (draft.source === player.id ? player : cabinet).instances.find(item => 'instanceId' in draft.selection && item.id === draft.selection.instanceId)?.itemId)
  const draftName = draftItem ? catalog.get(draftItem).name ?? draftItem : 'item'
  return <div onKeyDownCapture={event => {
    if (event.key !== 'Escape' || !draft && !gesture.current) return
    event.preventDefault()
    event.stopPropagation()
    clearDrag()
    if (draft) cancelDraft()
  }}>
    <Dialog open={mode === 'inspect'} title={title} onDismiss={close}>
      <WholeItemStock catalog={catalog} side={cabinet} attachedGrams={cabinetAttachedGrams} />
    </Dialog>
    <EquipmentTransferDialog open={mode === 'transfer'} title={title} eyebrow={eyebrow}
      onDismiss={close} actions={actions} feedback={message || typeof feedback === 'string' ? <span role="status">{message || feedback}</span> : feedback}
      moduleDropTarget={drop(cabinet)} inventoryDropTarget={drop(player)}
      moduleContent={<><WholeItemStock catalog={catalog} side={cabinet} attachedGrams={cabinetAttachedGrams} other={player} verb="Take" blocked={blocked} onTransfer={review}
        onDragStock={confirmTransfers && !narrow && !blocked && !draft ? start(cabinet) : undefined} onEndDrag={clearDrag} />{cabinetDetails}</>}
      inventoryContent={<WholeItemStock catalog={catalog} side={player} shownUsage={playerUsage} other={cabinet} verb="Store" blocked={blocked} onTransfer={review}
        onDragStock={confirmTransfers && !narrow && !blocked && !draft ? start(player) : undefined} onEndDrag={clearDrag} />}>
      {activeDrag && sourceStack && <p className="storage-drag-preview">
        <strong>{label(source.id)} → {label(target.id)}</strong>
        <span>{sourceStack.count} × {catalog.get(sourceStack.itemId).name ?? sourceStack.itemId}</span>
        <span>{offered > 0 ? `${source === player ? 'Store' : 'Take'}${offered < sourceStack.count ? ' up to' : ''} ${offered} · ${massAfter} g free after transfer` : 'Destination has no room for a whole item.'}</span>
      </p>}
      {draft && <div className="container-confirm">
        <p><strong>{label(draft.source)} → {label(draft.destination)}</strong></p>
        <p>{'count' in draft.selection ? draft.selection.count : 1} × {draftName}. Confirm to move this amount.</p>
        <button className="ui-button" ref={confirm} disabled={blocked} onClick={() => {
          cancelDraft()
          if (draft.observed !== observed) { setMessage('Cargo changed. Review a new transfer.'); return }
          onTransfer(draft.source, draft.destination, draft.selection)
        }}>{draft.source === player.id ? 'Confirm store' : 'Confirm take'}</button>
        <button className="ui-button" onClick={cancelDraft}>Cancel transfer</button>
      </div>}
    </EquipmentTransferDialog>
  </div>
}
