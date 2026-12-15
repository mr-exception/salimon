import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { openItemStorage } from '../../src/itemInventory/storageSession.ts'
import type { Selection } from '../../src/itemInventory/ledger.ts'
import { WholeItemStorageDialog } from '../../src/ui/WholeItemStorageDialog.tsx'
import '../../src/ui/primitives.css'
import './preview.css'

const key = 'salimon:inventory-qualification:fresh-v1'
const owner = 'fixture-pilot'
const permissions = { withdrawers: [owner], depositors: [owner] }
const fixture = openItemStorage({
  catalogId: 'synthetic-inventory-v1',
  store: {
    read: () => localStorage.getItem(key), write: value => localStorage.setItem(key, value),
    exclusive: action => navigator.locks.request(key, action),
  },
  definitions: [
    { id: 'mineral', unitGrams: 1000, stackLimit: 5, unique: false },
    { id: 'biomass', unitGrams: 500, stackLimit: 10, unique: false },
    { id: 'Temperature module', unitGrams: 500, stackLimit: 1, unique: true },
  ],
  locations: [
    { ...permissions, id: 'player', capacity: { grams: 10_000, slots: 12 },
      counts: [{ itemId: 'mineral', count: 3 }],
      instances: [{ id: 'fixture-module', itemId: 'Temperature module', condition: '1000/1' }] },
    { ...permissions, id: 'scout:storage', capacity: { grams: 50_000, slots: 3 },
      counts: [{ itemId: 'biomass', count: 2 }], instances: [] },
  ],
})

function InventoryPreview() {
  const [saved, setSaved] = useState(() => fixture.snapshot())
  const [open, setOpen] = useState<'inspect' | 'transfer' | null>(null)
  const [message, setMessage] = useState('')
  const [player, cabinet] = saved.locations
  async function move(source: string, destination: string, selection: Selection) {
    try {
      setSaved(await fixture.transfer(owner, source, destination, selection, saved.revision))
      setMessage('Transfer committed.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Transfer rejected.')
    }
  }
  return <main className="expedition-ui fixture">
    <p className="ui-eyebrow">Local qualification</p><h1>Scout cargo</h1>
    <p>Inventory revision {saved.revision}</p>
    <button onClick={() => setOpen('inspect')}>Inspect Scout Storage</button>
    <button onClick={() => setOpen('transfer')}>Transfer cargo</button>
    <WholeItemStorageDialog mode={open} title="Scout Storage" eyebrow="Scout / Cargo cabinet"
      catalog={fixture.catalog} player={player!} cabinet={cabinet!}
      onDismiss={() => setOpen(null)} feedback={message} onTransfer={(...args) => void move(...args)} />
  </main>
}

createRoot(document.getElementById('root')!).render(<InventoryPreview />)
