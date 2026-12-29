import { WHOLE_ITEM_CATALOG, RESOURCE_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { depositGear, withdrawGear } from '../../../core/src/crafting/gear-custody.ts'
import { moveItems } from '../../../core/src/crafting/resourceGathering.ts'
import { resourceInventoryUsage } from '../../../core/src/crafting/resourceInventory.ts'
import type { CargoView, StorageView } from '../../../core/src/gameplay-network/protocol.ts'
import type { ReactNode } from 'react'
import type { Location, Selection } from '../itemInventory/ledger.ts'
import { shipItemCatalog } from '../itemInventory/shipCatalog.ts'
import { WholeItemStorageDialog } from '../ui/WholeItemStorageDialog.tsx'
import { denialOf, inventoryOf, looseGear } from './cargo.ts'
import { ModuleService } from './ModuleService.tsx'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Scout Storage', eyebrow = 'Scout / Cargo cabinet'
const playerId = 'player'

const side = (id: string, cargo: CargoView): Location => ({ id, depositors: [], withdrawers: [],
  capacity: { grams: cargo.capacityGrams, slots: cargo.capacitySlots },
  counts: Object.entries(cargo.items).map(([itemId, count]) => ({ itemId, count })),
  instances: looseGear(cargo).map(({ id, definitionId, remaining }) => ({ id, itemId: definitionId, condition: remaining })) })

function transferDenial(from: CargoView, to: CargoView, selection: Selection) {
  const [source, destination] = [inventoryOf(from), inventoryOf(to)]
  return denialOf(() => 'instanceId' in selection
    ? resourceInventoryUsage(depositGear(destination, withdrawGear(source, selection.instanceId).gear), RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
    : moveItems(source, destination, selection.itemId, selection.count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG))
}

export function OnlineStoragePanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { self } = state
  // A character reaches the storage of one ship at a time.
  const cargo = self?.cargo, store = self?.storage?.find(({ id }) => id.startsWith('cargo:'))
  if (!cargo || !store) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const blocked = state.blocked ?? (self.ship?.modules.storage.upgrading ? 'Scout Storage is out of use until its upgrade is done.' : undefined)
  return <StorageTransfer title={title} eyebrow={eyebrow} cargo={cargo} store={store} blocked={blocked} requests={requests} state={state} onClose={onClose}
    details={self.ship && <ModuleService module="storage" view={self.ship.modules.storage} requests={requests} state={state} />} />
}

/** Moves whole items and loose gear between the character and one container in reach. */
export function StorageTransfer({ title, eyebrow, cargo, store, blocked, requests, state, details, onClose }: {
  title: string; eyebrow: string; cargo: CargoView; store: StorageView; blocked: string | undefined
  requests: ShipRequests; state: PanelState; details?: ReactNode; onClose: () => void
}) {
  const player = side(playerId, cargo), cabinet = side(store.id, store)
  return <div className="online-panel"><WholeItemStorageDialog mode="transfer" title={title} eyebrow={eyebrow} catalog={shipItemCatalog} player={player} cabinet={cabinet}
    playerUsage={cargo} cabinetUsage={{ grams: store.grams, slots: store.slots }}
    gearParts={id => [...cargo.gear ?? [], ...store.gear ?? []].flatMap(({ definitionId, location }) => location.kind === 'installed' && location.suitId === id ? [definitionId] : [])}
    confirmTransfers blockedReason={blocked}
    feedback={<PanelFeedback state={{ ...state, blocked }} />} actions={<RetryAction requests={requests} state={state} />} onDismiss={onClose}
    cabinetDetails={details}
    onTransfer={(source, _destination, selection) => {
      const direction = source === playerId ? 'store' : 'take'
      const target = { containerId: store.id, direction, carriedRevision: cargo.revision, storedRevision: store.revision } as const
      const [from, to] = direction === 'store' ? [cargo, store] : [store, cargo]
      requests.send('instanceId' in selection ? { kind: 'move-gear', gearId: selection.instanceId, ...target }
        : { kind: 'move-items', itemId: selection.itemId, count: selection.count, ...target },
      direction === 'store' ? `Stored in ${title}.` : 'Moved to your inventory.', transferDenial(from, to, selection))
    }} /></div>
}
