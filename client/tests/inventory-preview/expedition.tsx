import { createRoot } from 'react-dom/client'
import { ExpeditionShell, type InventoryQualification } from '../../src/ExpeditionShell.tsx'
import { openItemStorage } from '../../src/itemInventory/storageSession.ts'
import { RESOURCE_SAVE_KEY, type ResourceStorage } from '../../src/resourceSession.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from '../../src/scoutResourceContainer.ts'
import { STORAGE_CAPACITY } from '../../src/scoutLayout.ts'
import { PLAYER_ID } from '../../src/topDownRuntime.ts'
import '../../src/styles.css'

interface FixtureRecord { world: string; cargo: string | null }
const key = 'salimon:qualification:r1-expedition-v1'
const read = (): FixtureRecord | null => {
  const raw = localStorage.getItem(key)
  return raw === null ? null : JSON.parse(raw) as FixtureRecord
}
const write = (next: FixtureRecord) => localStorage.setItem(key, JSON.stringify(next))

function worldStorage(fresh: boolean): ResourceStorage {
  return {
    getItem(name) {
      if (name !== RESOURCE_SAVE_KEY) throw Error('Unexpected expedition record')
      return read()?.world ?? null
    },
    setItem(name, world) {
      if (name !== RESOURCE_SAVE_KEY) throw Error('Unexpected expedition record')
      write({ world, cargo: fresh ? null : read()?.cargo ?? null })
      fresh = false
    },
  }
}

const owner = PLAYER_ID
const access = { withdrawers: [owner], depositors: [owner] }
const inventory = openItemStorage({
  catalogId: 'provisional-scout-v1',
  definitions: [
    { id: 'mineral', unitGrams: 1_000, stackLimit: 5, unique: false, yieldJoules: 500_000 },
    { id: 'biomass', unitGrams: 500, stackLimit: 10, unique: false, yieldJoules: 1_000_000 },
    { id: 'Temperature module', unitGrams: 500, stackLimit: 1, unique: true },
  ],
  locations: [
    { ...access, id: PLAYER_ID, capacity: { grams: 10_000, slots: 12 }, counts: [{ itemId: 'mineral', count: 3 }],
      instances: [{ id: 'qualification-module', itemId: 'Temperature module', condition: '1000/1' }] },
    { ...access, id: SCOUT_RESOURCE_CONTAINER_ID, capacity: { grams: STORAGE_CAPACITY.massG, slots: 12 },
      counts: [{ itemId: 'biomass', count: 2 }], instances: [] },
  ],
  store: {
    read: () => read()?.cargo ?? null,
    write(cargo) {
      const expedition = read()
      if (!expedition) throw Error('No fresh expedition')
      write({ ...expedition, cargo })
    },
    exclusive: action => navigator.locks.request(`${key}:cargo`, action),
  },
})
const inventoryQualification: InventoryQualification = { lockName: key, storage: worldStorage, inventory, principal: owner }

createRoot(document.getElementById('root')!).render(
  <ExpeditionShell direct={localStorage.getItem(key) !== null && new URLSearchParams(location.search).get('scene') === 'expedition'} inventoryQualification={inventoryQualification} />,
)
