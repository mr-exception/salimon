import { useState } from 'react'
import { scoutStoredGear } from './equipment.ts'
import { usage, type Location } from './itemInventory/ledger.ts'
import { shipItemCatalog } from './itemInventory/shipCatalog.ts'
import { RESOURCE_CATALOG, type ResourceSession } from './resourceSession.ts'
import { SCOUT_RESOURCE_CONTAINER_ID } from './scoutResourceContainer.ts'
import type { ResourceContainerInteraction } from './resourceContainerInteraction.ts'
import { resourceInventoryUsage } from './resourceInventory.ts'
import { WholeItemStorageDialog } from './ui/WholeItemStorageDialog.tsx'

export function ExpeditionCargoPanel({ session, interaction, onChange, onClose }: {
  session: ResourceSession
  interaction?: ResourceContainerInteraction
  onChange?(): void
  onClose(): void
}) {
  const [feedback, setFeedback] = useState('')
  const { revision, inventory, stores } = session.snapshot
  const store = stores[interaction?.storeId ?? SCOUT_RESOURCE_CONTAINER_ID]!
  const mainCabinet = store.id === SCOUT_RESOURCE_CONTAINER_ID
  const gear = inventory.equipment!.instances
  const mount = (id: string, grams: number, slots: number, items: Readonly<Record<string, number>>, player: boolean): Location => ({
    id, capacity: { grams, slots }, depositors: [], withdrawers: [],
    counts: Object.entries(items).map(([itemId, count]) => ({ itemId, count })),
    instances: (mainCabinet ? gear : []).filter(g => player ? g.location.kind === 'inventory' : g.location.kind === 'drawer' || g.location.kind === 'module-storage')
      .map(g => ({ id: g.id, itemId: g.definitionId, condition: g.remaining })),
  })
  const player = mount('player', inventory.capacityGrams, inventory.capacitySlots, inventory.items, true)
  const cabinet = mount(store.id, store.capacityGrams, store.capacitySlots!, store.items!, false)
  const carried = resourceInventoryUsage(inventory, RESOURCE_CATALOG, session.itemCatalog)
  const stored = usage(shipItemCatalog, cabinet), { attachedGrams } = scoutStoredGear(inventory.equipment)

  return <WholeItemStorageDialog mode={interaction ? 'transfer' : 'inspect'} title={mainCabinet ? "Scout Storage" : interaction!.title} eyebrow={mainCabinet ? "Scout / Cargo cabinet" : "Scout / Cabin"}
    catalog={shipItemCatalog} player={player} cabinet={cabinet} playerUsage={carried} cabinetUsage={{ grams: Number(stored.grams) + (mainCabinet ? attachedGrams : 0), slots: Number(stored.slots) }}
    gearParts={id => gear.flatMap(({ definitionId, location }) => location.kind === 'installed' && location.suitId === id ? [definitionId] : [])}
    confirmTransfers feedback={session.error || feedback} onDismiss={onClose}
    onTransfer={(source, destination, selection) => {
      if (source === destination || !interaction) return
      const ok = interaction.transferCargo(source === player.id ? 'deposit' : 'withdraw', selection, revision)
      setFeedback(ok ? 'Transfer committed.' : session.feedback || 'Transfer rejected.')
      onChange?.()
    }} />
}
