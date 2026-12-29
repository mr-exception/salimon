import { useEffect, useRef } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { depositGear } from '../../../core/src/crafting/gear-custody.ts'
import { addCountItem, resourceInventoryUsage } from '../../../core/src/crafting/resourceInventory.ts'
import type { CargoView, LootView } from '../../../core/src/gameplay-network/protocol.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { BoxIcon, PersonIcon, StatusIcon } from '../ui/icons.tsx'
import { Capacity, PanelColumn, PanelColumns, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { denialOf, inventoryOf, itemName, looseGear } from './cargo.ts'
import { ItemQuantity, ItemRow } from './ItemQuantity.tsx'
import { LifetimeRows } from './Lifetime.tsx'
import { LooseGear } from './LooseGear.tsx'
import type { PanelState, ShipRequests } from './shipRequests.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Dropped belongings', eyebrow = 'Anyone may take them'

const itemDenial = (cargo: CargoView, itemId: string, count: number) =>
  denialOf(() => addCountItem(inventoryOf(cargo), itemId, count, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG))

/** How many of the items fit, up to everything that lies there. */
function fitting(cargo: CargoView, itemId: string, count: number) {
  let fits = count
  while (fits > 0 && itemDenial(cargo, itemId, fits)) fits--
  return fits
}

/** What lies within reach, container by container, is on the left, and what the character carries on the right. */
export function OnlineLootPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const { cargo, loot = [], wreck } = state.self ?? {}
  const root = useRef<HTMLDivElement>(null)
  // A container keeps its number while the panel is open, also when another one disappears.
  const numbers = useRef(new Map<string, number>()).current
  for (const { id } of loot) if (!numbers.has(id)) numbers.set(id, numbers.size + 1)
  // What was taken, by this player or another, goes with its button. The focus returns to the dialog.
  useEffect(() => { if (document.activeElement === document.body) root.current?.querySelector('dialog')?.focus({ preventScroll: true }) }, [loot])
  if (!cargo) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  return <div ref={root} className="expedition-ui online-panel"><EquipmentDialog wide open title={title} eyebrow={eyebrow} icon={<BoxIcon />} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <PanelColumns>
      <PanelColumn>
        {wreck && <PanelSection title="Wreck" icon={<StatusIcon />}>
          <LifetimeRows of={wreck} state={state} />
          <p>The wreck and everything in it share one grade and disappear together.</p>
        </PanelSection>}
        {loot.map(container => <Container key={container.id} name={numbers.size > 1 ? `Container ${numbers.get(container.id)}` : 'Container'}
          container={container} cargo={cargo} state={state} requests={requests} ownLifetime={!wreck} />)}
        {/* Core does not say why something is gone. */}
        {!loot.length && <PanelSection title="Container" icon={<BoxIcon />}>
          <p>{state.phase === 'done' ? 'Nothing is left here.' : 'Nothing lies within reach. Someone may have taken it, its time may have run out, or you are too far away.'}</p>
        </PanelSection>}
      </PanelColumn>
      <PanelColumn><Load cargo={cargo} /></PanelColumn>
    </PanelColumns>
  </EquipmentDialog></div>
}

function Container({ name, container, cargo, state, requests, ownLifetime }: {
  name: string; container: LootView; cargo: CargoView; state: PanelState; requests: ShipRequests
  /** What lies in a wreck has the lifetime of the wreck. */
  ownLifetime: boolean
}) {
  const { id: lootId, revision: lootRevision, items, grams, gear = [] } = container, { blocked } = state
  const seen = { lootId, lootRevision, carriedRevision: cargo.revision }, entries = Object.entries(items)
  return <PanelSection title={name} icon={<BoxIcon />} status={`${formatCargoKilograms(grams)} kg`}>
    {ownLifetime && <LifetimeRows of={container} state={state} />}
    {entries.length > 0 && <PanelRows label="Items">{entries.map(([itemId, count]) => {
      const fits = fitting(cargo, itemId, count)
      return <ItemQuantity key={itemId} itemId={itemId} count={count} most={fits} verb="Take" blocked={blocked}
        denial={fits ? undefined : itemDenial(cargo, itemId, 1)}
        onChoose={taken => requests.send({ kind: 'take-loot', ...seen, itemId, count: taken }, `You took ${taken} ${itemName(itemId)}.`)} />
    })}</PanelRows>}
    <LooseGear gear={gear}>{(piece, modules, label) => {
      const denial = denialOf(() => resourceInventoryUsage(depositGear(inventoryOf(cargo),
        [{ ...piece, location: { kind: 'inventory' } }, ...modules]), RESOURCE_CATALOG, WHOLE_ITEM_CATALOG))
      return <Button unavailable={!!blocked} disabledReason={denial}
        onClick={() => requests.send({ kind: 'take-loot-gear', ...seen, gearId: piece.id }, `You took the ${label}.`)}>Take {label}</Button>
    }}</LooseGear>
  </PanelSection>
}

/** What the character carries already, to see what still fits. */
function Load({ cargo }: { cargo: CargoView }) {
  const items = Object.entries(cargo.items), loose = looseGear(cargo)
  return <PanelSection title="You carry" icon={<PersonIcon />}>
    <Capacity label="Carried weight" {...cargo} />
    {items.length > 0 && <PanelRows label="Carried items">{items.map(([itemId, count]) => <ItemRow key={itemId} itemId={itemId} count={count} />)}</PanelRows>}
    <LooseGear label="Carried gear" gear={[...loose, ...(cargo.gear ?? []).filter(({ location }) => location.kind === 'installed')]} />
    {!items.length && !loose.length && <p>You carry nothing.</p>}
    <p>To make room, drop something in Equipment.</p>
  </PanelSection>
}
