import { useState } from 'react'
import { usage, type ItemCatalog, type Location, type Selection } from '../itemInventory/ledger.ts'
import { EquipmentTransferDialog } from './EquipmentTransferDialog.tsx'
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
  feedback: string
  onDismiss(): void
  onTransfer(source: string, destination: string, selection: Selection): void
}

export function WholeItemStock({ catalog, side, other, verb, shownUsage, attachedGrams = 0, onTransfer }: {
  catalog: ItemCatalog
  side: Location
  other?: Location
  verb?: 'Store' | 'Take'
  shownUsage?: Props['playerUsage']
  attachedGrams?: number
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
        return <li key={item.itemId}>
          <span>{label} × {item.count}</span>
          {other && <>
            <label>{label} quantity <input type="text" inputMode="numeric" value={amount}
              onChange={event => setAmounts({ ...amounts, [item.itemId]: event.target.value })} /></label>
            <button className="ui-button" disabled={!valid} onClick={() => move({ itemId: item.itemId, count })}>
              {verb} {valid ? count : ''} {label}
            </button>
          </>}
        </li>
      })}
      {side.instances.map(item => <li key={item.id}>
        <span>{catalog.get(item.itemId).name ?? item.itemId} · condition {item.condition}</span>
        {other && <button className="ui-button" onClick={() => move({ instanceId: item.id })}>{verb} {catalog.get(item.itemId).name ?? item.itemId}</button>}
      </li>)}
    </ul>
  </>
}

export function WholeItemStorageDialog({ mode, title, eyebrow, catalog, player, cabinet, playerUsage, cabinetAttachedGrams, feedback, onDismiss, onTransfer }: Props) {
  return <>
    <Dialog open={mode === 'inspect'} title={title} onDismiss={onDismiss}>
      <WholeItemStock catalog={catalog} side={cabinet} attachedGrams={cabinetAttachedGrams} onTransfer={onTransfer} />
    </Dialog>
    <EquipmentTransferDialog children={null} open={mode === 'transfer'} title={title} eyebrow={eyebrow}
      onDismiss={onDismiss} feedback={<span role="status">{feedback}</span>}
      moduleContent={<WholeItemStock catalog={catalog} side={cabinet} attachedGrams={cabinetAttachedGrams} other={player} verb="Take" onTransfer={onTransfer} />}
      inventoryContent={<WholeItemStock catalog={catalog} side={player} shownUsage={playerUsage} other={cabinet} verb="Store" onTransfer={onTransfer} />} />
  </>
}
