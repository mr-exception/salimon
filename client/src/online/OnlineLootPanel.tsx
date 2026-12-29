import type { ReactNode } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { depositGear } from '../../../core/src/crafting/gear-custody.ts'
import { addCountItem, resourceInventoryUsage } from '../../../core/src/crafting/resourceInventory.ts'
import type { CargoView, LootView } from '../../../core/src/gameplay-network/protocol.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { PanelRows } from '../ui/panels.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { denialOf, inventoryOf, itemName } from './cargo.ts'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { Lifetime } from './Lifetime.tsx'
import { ItemQuantity } from './ItemQuantity.tsx'
import { LooseGear } from './LooseGear.tsx'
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
  const cargo = state.self?.cargo, loot = state.self?.loot ?? [], wreck = state.self?.wreck
  // The last answer stays readable after everything was taken.
  if (!cargo || !loot.length && !state.message) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  return <div className="expedition-ui online-panel equipment-panel"><EquipmentDialog open title={title} eyebrow={eyebrow} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <p>You carry {formatCargoKilograms(cargo.grams)} / {formatCargoKilograms(cargo.capacityGrams)} kg · {cargo.slots} / {cargo.capacitySlots} slots</p>
    {!loot.length && <p>Nothing is left here.</p>}
    {wreck && <Lifetime of={wreck} name="This wreck and everything in it" state={state} />}
    {loot.length > 0 && <p className="lifetime-note">Everything stays for as long as anyone is within 100 m.</p>}
    {loot.map((container, index) => <Container key={container.id} name={loot.length > 1 ? `Container ${index + 1}` : 'Container'}
      container={container} cargo={cargo} blocked={state.blocked} requests={requests} lifetime={!wreck && <Lifetime of={container} state={state} />} />)}
  </EquipmentDialog></div>
}

function Container({ name, container, cargo, blocked, requests, lifetime }: {
  lifetime: ReactNode
  name: string; container: LootView; cargo: CargoView; blocked: PanelState['blocked']; requests: ShipRequests
}) {
  const { id: lootId, revision: lootRevision, items, grams, gear = [] } = container
  const seen = { lootId, lootRevision, carriedRevision: cargo.revision }
  return <section aria-label={name}>
    <h3>{name} · {formatCargoKilograms(grams)} kg</h3>
    {lifetime}
    <PanelRows label="Items">{Object.entries(items).map(([itemId, count]) => {
      const fits = fitting(cargo, itemId, count)
      return <ItemQuantity key={itemId} itemId={itemId} count={count} most={fits} verb="Take" blocked={blocked}
        denial={fits ? undefined : itemDenial(cargo, itemId, 1)}
        onChoose={taken => requests.send({ kind: 'take-loot', ...seen, itemId, count: taken }, `You took ${taken} ${itemName(itemId)}.`)} />
    })}</PanelRows>
    <LooseGear gear={gear}>{(piece, modules, label) => {
      const denial = denialOf(() => resourceInventoryUsage(depositGear(inventoryOf(cargo),
        [{ ...piece, location: { kind: 'inventory' } }, ...modules]), RESOURCE_CATALOG, WHOLE_ITEM_CATALOG))
      return <Button unavailable={!!blocked} disabledReason={denial}
        onClick={() => requests.send({ kind: 'take-loot-gear', ...seen, gearId: piece.id }, `You took the ${label}.`)}>Take {label}</Button>
    }}</LooseGear>
  </section>
}
