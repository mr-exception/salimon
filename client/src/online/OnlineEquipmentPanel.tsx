import { useEffect, useRef, useState } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { GEAR_DEFINITIONS } from '../../../core/src/crafting/equipment.ts'
import { applyGearCommand, type GearCommand } from '../../../core/src/crafting/gear-command.ts'
import { resourceInventoryUsage } from '../../../core/src/crafting/resourceInventory.ts'
import type { GearPlace, GearView } from '../../../core/src/gameplay-network/protocol.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { EquipmentIcon } from '../rendering/EquipmentIcon.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import { BoxIcon, ShieldIcon, SlotIcon, SuitIcon } from '../ui/icons.tsx'
import { Capacity, Field, PanelColumn, PanelColumns, PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, EquipmentDialog, Progress } from '../ui/primitives.tsx'
import { denialOf, durabilityText, gearName, inventoryOf, isDestroyed, isStabilizer, isSuit, itemName, wholeHp } from './cargo.ts'
import { protectionOutside } from './condition.ts'
import { ItemQuantity } from './ItemQuantity.tsx'
import type { OwnState } from './panelServer.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Equipment', eyebrow = 'Scout / Survival equipment'
const slots = [0, 1] as const

/** The worn suit with its two module slots is on the left, and everything carried on the right. */
export function OnlineEquipmentPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const [suitId, setSuitId] = useState('')
  const { self, blocked } = state, cargo = self?.cargo
  const root = useRef<HTMLDivElement>(null), acted = useRef<string>(undefined)
  // Changed gear moves to another list, and its button goes with it. The focus follows the piece, or returns to the dialog.
  useEffect(() => {
    if (acted.current === undefined || document.activeElement !== document.body) return
    const row = [...root.current!.querySelectorAll<HTMLElement>('[data-gear-id]')].find(({ dataset }) => dataset.gearId === acted.current)
    const next = row?.querySelector<HTMLElement>('button') ?? root.current!.querySelector<HTMLElement>('dialog')
    next?.focus()
    acted.current = undefined
  }, [cargo?.revision])
  if (!cargo) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const { gear = [], revision: carriedRevision } = cargo
  const items = Object.entries(cargo.items)
  const worn = gear.find(({ location }) => location.kind === 'equipped')
  const suits = gear.filter(isSuit)
  const target = suits.find(({ id }) => id === suitId) ?? worn ?? suits[0]
  const suitName = (id: string) => `Suit ${suits.findIndex(suit => suit.id === id) + 1}`
  const fitted = (id: string | undefined, slot: 0 | 1) =>
    gear.find(({ location }) => location.kind === 'installed' && location.suitId === id && location.slot === slot)
  const loose = gear.filter(({ location }) => location.kind === 'inventory')

  const send = (gearId: string, ...request: Parameters<typeof requests.send>) => {
    acted.current = gearId
    requests.send(...request)
  }
  /** What the shared rules say about a change, before asking the server. */
  const denial = (command: GearCommand) => denialOf(() => {
    const load = inventoryOf(cargo)
    resourceInventoryUsage({ ...load, equipment: applyGearCommand(load.equipment!, command) }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  })
  const place = (item: GearView, to: GearPlace, label: string, done: string) =>
    <Button key={label} variant={to.kind === 'inventory' ? 'secondary' : 'primary'} unavailable={!!blocked} disabledReason={denial({ kind: 'move', id: item.id, from: item.location, to })}
      onClick={() => send(item.id, { kind: 'place-gear', gearId: item.id, to, carriedRevision }, done)}>{label}</Button>

  function actions(item: GearView) {
    const { id, location } = item, name = gearName(item.definitionId)
    if (isStabilizer(item)) return null
    if (!isSuit(item)) return <>
      {target && slots.filter(slot => location.kind !== 'installed' || location.suitId !== target.id || !fitted(target.id, slot)).map(slot =>
        place(item, { kind: 'installed', suitId: target.id, slot }, `Install in slot ${slot + 1}`, `${name} installed in slot ${slot + 1}.`))}
      {location.kind !== 'inventory' && place(item, { kind: 'inventory' }, 'Remove from suit', `${name} moved to your inventory.`)}
    </>
    if (location.kind === 'equipped') return place(item, { kind: 'inventory' }, 'Take off', `${name} moved to your inventory.`)
    if (!worn) return place(item, { kind: 'equipped' }, 'Wear suit', `${name} on.`)
    return <Button unavailable={!!blocked} disabledReason={denial({ kind: 'switch', id, from: location, equippedId: worn.id, unequipTo: { kind: 'inventory' } })}
      onClick={() => send(id, { kind: 'switch-suit', gearId: id, wornId: worn.id, carriedRevision }, 'Suits switched. You carry the other one.')}>Switch to this suit</Button>
  }

  /** One piece of gear as it is, with everything that can be done with it now. What is worn has a bar for its condition. */
  function row(item: GearView, where?: string) {
    const inUse = item === worn || item.location.kind === 'installed' && item.location.suitId === worn?.id
    const { id, definitionId, remaining, location } = item, { grams, protection } = GEAR_DEFINITIONS[definitionId]!
    const use = isSuit(item) ? undefined : isStabilizer(item) ? 'works from Scout Storage, on the hull of another Scout' : `${protection} HP/s protection${!inUse ? ' in a worn suit' : isDestroyed(worn!) ? ' once the suit is repaired' : ''}`
    const free = isSuit(item) && !inUse ? slots.filter(slot => !fitted(id, slot)).map(slot => slot + 1) : []
    const nearlyGone = isSuit(item) && !wholeHp(remaining) && (isDestroyed(item) ? 'destroyed' : 'less than 1 HP left')
    return <PanelRow key={id} data-gear-id={id} stacked icon={<EquipmentIcon gear={item} />} name={isSuit(item) ? `${gearName(definitionId)} · ${suitName(id)}` : gearName(definitionId)}
      detail={[where, nearlyGone, `${formatCargoKilograms(grams)} kg`, use, free.length > 0 && `${free.length > 1 ? 'slots' : 'slot'} ${free.join(' and ')} empty`].filter(Boolean).join(' · ')} value={inUse ? undefined : durabilityText(remaining)}>
      {inUse && <Progress label="Condition" value={wholeHp(remaining)} max={1000} unit="HP" />}
      {actions(item)}
      {location.kind === 'inventory' && <Button variant="secondary" unavailable={!!blocked}
        onClick={() => send(id, { kind: 'drop-gear', gearId: id, carriedRevision }, `You dropped the ${gearName(definitionId)}.`)}>Drop</Button>}
    </PanelRow>
  }
  const inSlots = (suit: GearView) => slots.map(slot => {
    const module = fitted(suit.id, slot)
    return module ? row(module, `Slot ${slot + 1}${suit === worn ? '' : ` of ${suitName(suit.id)}`}`)
      : suit === worn && <PanelRow key={slot} icon={<SlotIcon />} name="Empty" detail={`Slot ${slot + 1}`} />
  })

  return <div ref={root} className="expedition-ui online-panel"><EquipmentDialog wide open title={title} eyebrow={eyebrow} icon={<SuitIcon />} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <PanelColumns>
      <PanelColumn>
        <PanelSection title="Worn suit" icon={<SuitIcon />}>
          {worn ? <>
            {isDestroyed(worn) && <StatusMessage priority="critical">This suit is destroyed, so its modules do not protect you. Take it off and repair it at the Gear Crafting Bench.</StatusMessage>}
            <div className="gear-rows"><PanelRows label="Worn suit and its slots">{row(worn, 'Worn')}{inSlots(worn)}</PanelRows></div>
          </> : <p>No spacesuit worn · no protection</p>}
          <p>Change gear while you stand inside a Scout. Worn gear does not use your carry weight.</p>
        </PanelSection>
        <Outside climate={self.climate} cargo={cargo} />
      </PanelColumn>
      <PanelColumn>
        <PanelSection title="Carried gear" icon={<ShieldIcon />}>
          <Capacity label="Carried weight" {...cargo} />
          {suits.length > 1 && <Field label="Suit that gets the modules"><select value={target?.id} onChange={event => setSuitId(event.target.value)}>
            {suits.map(({ id, location, remaining }) => <option key={id} value={id}>{suitName(id)} · {location.kind === 'equipped' ? 'worn' : 'carried'} · {durabilityText(remaining)}</option>)}
          </select></Field>}
          {loose.length ? <div className="gear-rows"><PanelRows label="Carried gear">
            {loose.map(item => isSuit(item) ? [row(item), ...inSlots(item)] : row(item))}
          </PanelRows></div> : <p>You carry no gear.</p>}
          <p>Store loose gear at Scout Storage.</p>
        </PanelSection>
        <PanelSection title="Carried items" icon={<BoxIcon />}>
          {items.length ? <PanelRows label="Carried items">{items.map(([itemId, count]) =>
            <ItemQuantity key={itemId} itemId={itemId} count={count} most={count} verb="Drop" blocked={blocked}
              onChoose={dropped => send('', { kind: 'drop-items', itemId, count: dropped, carriedRevision }, `You dropped ${dropped} ${itemName(itemId)}.`)} />)}</PanelRows>
            : <p>You carry no items.</p>}
          <p>What you drop lies where you stand. Anyone may take it, and after a while it disappears.</p>
        </PanelSection>
      </PanelColumn>
    </PanelColumns>
  </EquipmentDialog></div>
}

/** The published conditions outside against what the worn suit stops. */
function Outside({ climate, cargo }: Pick<OwnState, 'climate' | 'cargo'>) {
  if (!climate) return null
  const rows = protectionOutside({ climate, cargo })
  return <PanelSection title="Conditions outside" icon={<ShieldIcon />} status={`${climate.temperatureC}°C`}>
    {rows.length ? <PanelRows label="Protection against the conditions outside">{rows.map(({ label, incoming, available, status }) =>
      <PanelRow key={label} name={label} detail={`${incoming} HP/s outside · your suit stops up to ${available} HP/s`} value={status} />)}</PanelRows>
      : <p>Nothing outside harms you, even without a suit.</p>}
  </PanelSection>
}
