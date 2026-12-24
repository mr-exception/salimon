import { useState } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { depositGear } from '../../../core/src/crafting/gear-custody.ts'
import { addCountItem, resourceInventoryUsage } from '../../../core/src/crafting/resourceInventory.ts'
import type { CargoView, GearView, LootView } from '../../../core/src/gameplay-network/protocol.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { EquipmentIcon } from '../rendering/EquipmentIcon.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { denialOf, durabilityText, gearName, inventoryOf, itemName } from './cargo.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import '../equipmentUi.css'

const title = 'Dropped belongings', eyebrow = 'Anyone may take them'

const itemDenial = (cargo: CargoView, itemId: string, count: number) =>
  denialOf(() => addCountItem(inventoryOf(cargo), itemId, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG))

/** How many of the items fit, up to everything that lies there. */
function fitting(cargo: CargoView, itemId: string, count: number) {
  let fits = count
  while (fits > 0 && itemDenial(cargo, itemId, fits)) fits--
  return fits
}

export function OnlineLootPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const cargo = state.self?.cargo, loot = state.self?.loot ?? []
  // The last answer stays readable after everything was taken.
  if (!cargo || !loot.length && !state.message) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  return <div className="expedition-ui online-panel equipment-panel"><EquipmentDialog open title={title} eyebrow={eyebrow} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <p>You carry {formatCargoKilograms(cargo.grams)} / {formatCargoKilograms(cargo.capacityGrams)} kg · {cargo.slots} / {cargo.capacitySlots} slots</p>
    {!loot.length && <p>Nothing is left here.</p>}
    {loot.map((container, index) => <Container key={container.id} name={loot.length > 1 ? `Container ${index + 1}` : 'Container'}
      container={container} cargo={cargo} blocked={state.blocked} requests={requests} />)}
  </EquipmentDialog></div>
}

function Container({ name, container, cargo, blocked, requests }: {
  name: string; container: LootView; cargo: CargoView; blocked: PanelState['blocked']; requests: ShipRequests
}) {
  const { id: lootId, revision: lootRevision, items, grams, gear = [] } = container
  const seen = { lootId, lootRevision, carriedRevision: cargo.revision }
  const loose = gear.filter(({ location }) => location.kind !== 'installed')
  const modulesOf = (suit: GearView) => gear.filter(({ location }) => location.kind === 'installed' && location.suitId === suit.id)
  return <section aria-label={name}>
    <h3>{name} · {formatCargoKilograms(grams)} kg</h3>
    <ul className="online-stock">{Object.entries(items).map(([itemId, count]) =>
      <LootItem key={itemId} itemId={itemId} count={count} cargo={cargo} blocked={blocked}
        onTake={taken => requests.send({ kind: 'take-loot', ...seen, itemId, count: taken }, `You took ${taken} ${itemName(itemId)}.`)} />)}</ul>
    <ul className="gear-list">{loose.map(piece => {
      const modules = modulesOf(piece), label = gearName(piece.definitionId)
      const denial = denialOf(() => resourceInventoryUsage(depositGear(inventoryOf(cargo),
        [{ ...piece, location: { kind: 'inventory' } }, ...modules]), RESOURCE_CATALOG, WHOLE_ITEM_CATALOG))
      return <li key={piece.id} data-gear-id={piece.id}>
        <div className="gear-item-heading"><EquipmentIcon gear={piece} /><strong>{label}</strong></div>
        <p>{durabilityText(piece.remaining)}{modules.length > 0 && ` · with ${modules.map(({ definitionId }) => gearName(definitionId)).join(' and ')}`}</p>
        <div className="gear-actions"><Button unavailable={!!blocked} disabledReason={denial}
          onClick={() => requests.send({ kind: 'take-loot-gear', ...seen, gearId: piece.id }, `You took the ${label}.`)}>Take {label}</Button></div>
      </li>
    })}</ul>
  </section>
}

function LootItem({ itemId, count, cargo, blocked, onTake }: {
  itemId: string; count: number; cargo: CargoView; blocked: PanelState['blocked']; onTake: (count: number) => void
}) {
  const [wanted, setWanted] = useState(Infinity)
  const fits = fitting(cargo, itemId, count)
  const taken = Math.min(wanted, fits)
  return <li>
    <span>{itemName(itemId)} × {count}</span>
    {fits > 1 && <label>Quantity <select value={taken} aria-label={`${itemName(itemId)} quantity`} onChange={event => setWanted(Number(event.target.value))}>
      {Array.from({ length: fits }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
    </select></label>}
    <Button unavailable={!!blocked} disabledReason={fits ? undefined : itemDenial(cargo, itemId, 1)}
      onClick={() => onTake(taken)}>Take {taken || 1} {itemName(itemId)}</Button>
  </li>
}
