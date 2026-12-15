import { useState } from 'react'
import { usage, type ItemCatalog, type Location, type Selection } from '../itemInventory/ledger.ts'
import { EquipmentTransferDialog } from './EquipmentTransferDialog.tsx'
import { Dialog } from './primitives.tsx'

interface Props {
  mode: 'inspect' | 'transfer' | null
  catalog: ItemCatalog
  player: Location
  cabinet: Location
  feedback: string
  onDismiss(): void
  onTransfer(source: string, destination: string, selection: Selection): void
}

function Stock({ catalog, side, other, onTransfer }: {
  catalog: ItemCatalog
  side: Location
  other?: Location
  onTransfer: Props['onTransfer']
}) {
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const balance = usage(catalog, side)
  const verb = side.id === 'player' ? 'Store' : 'Take'
  const move = (selection: Selection) => { if (other) onTransfer(side.id, other.id, selection) }
  return <>
    <p className="meters">{String(balance.grams)} / {side.capacity.grams} g · {String(balance.slots)} / {side.capacity.slots} slots</p>
    {!side.counts.length && !side.instances.length && <p>No items.</p>}
    <ul className="stock">
      {side.counts.map(item => {
        const amount = amounts[item.itemId] ?? '1'
        const count = Number(amount)
        const valid = /^[1-9][0-9]*$/.test(amount) && Number.isSafeInteger(count) && count <= item.count
        return <li key={item.itemId}>
          <span>{item.itemId} × {item.count}</span>
          {other && <>
            <label>{item.itemId} quantity <input type="text" inputMode="numeric" value={amount}
              onChange={event => setAmounts({ ...amounts, [item.itemId]: event.target.value })} /></label>
            <button disabled={!valid} onClick={() => move({ itemId: item.itemId, count })}>
              {verb} {valid ? count : ''} {item.itemId}
            </button>
          </>}
        </li>
      })}
      {side.instances.map(item => <li key={item.id}>
        <span>{item.itemId} · condition {item.condition}</span>
        {other && <button onClick={() => move({ instanceId: item.id })}>{verb} {item.itemId}</button>}
      </li>)}
    </ul>
  </>
}

export function WholeItemStorageDialog({ mode, catalog, player, cabinet, feedback, onDismiss, onTransfer }: Props) {
  return <>
    <Dialog open={mode === 'inspect'} title="Scout Storage" onDismiss={onDismiss}>
      <Stock catalog={catalog} side={cabinet} onTransfer={onTransfer} />
    </Dialog>
    <EquipmentTransferDialog children={null} open={mode === 'transfer'} title="Scout Storage" eyebrow="Scout / Cargo cabinet"
      onDismiss={onDismiss} feedback={<span role="status">{feedback}</span>}
      moduleContent={<Stock catalog={catalog} side={cabinet} other={player} onTransfer={onTransfer} />}
      inventoryContent={<Stock catalog={catalog} side={player} other={cabinet} onTransfer={onTransfer} />} />
  </>
}
