import { useState } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { GEAR_DEFINITIONS } from '../../../core/src/crafting/equipment.ts'
import { applyGearCommand, type GearCommand } from '../../../core/src/crafting/gear-command.ts'
import { resourceInventoryUsage } from '../../../core/src/crafting/resourceInventory.ts'
import type { GearPlace, GearView } from '../../../core/src/gameplay-network/protocol.ts'
import { EquipmentIcon } from '../rendering/EquipmentIcon.tsx'
import { Button, EquipmentDialog, Progress } from '../ui/primitives.tsx'
import { denialOf, durabilityText, gearName, inventoryOf, isStabilizer, isSuit, itemName, wholeHp } from './cargo.ts'
import { ItemQuantity } from './ItemQuantity.tsx'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'
import '../equipmentUi.css'

const title = 'Equipment', eyebrow = 'Scout / Survival equipment'
const slots = [0, 1] as const
const placeNames = { inventory: 'Carried', equipped: 'Worn' } as const

export function OnlineEquipmentPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const [suitId, setSuitId] = useState('')
  const { self, blocked } = state, cargo = self?.cargo
  if (!cargo) return <UnavailablePanel title={title} eyebrow={eyebrow} state={state} onClose={onClose} />
  const { gear = [], revision: carriedRevision } = cargo
  const items = Object.entries(cargo.items)
  const worn = gear.find(({ location }) => location.kind === 'equipped')
  const suits = gear.filter(isSuit)
  const target = suits.find(({ id }) => id === suitId) ?? worn ?? suits[0]
  const suitName = (id: string) => `Suit ${suits.findIndex(suit => suit.id === id) + 1}`
  const fitted = (id: string | undefined, slot: 0 | 1) =>
    gear.find(({ location }) => location.kind === 'installed' && location.suitId === id && location.slot === slot)

  /** What the shared rules say about a change, before asking the server. */
  const denial = (command: GearCommand) => denialOf(() => {
    const load = inventoryOf(cargo)
    resourceInventoryUsage({ ...load, equipment: applyGearCommand(load.equipment!, command) }, RESOURCE_CATALOG, WHOLE_ITEM_CATALOG)
  })
  const place = (item: GearView, to: GearPlace, label: string, done: string) =>
    <Button key={label} unavailable={!!blocked} disabledReason={denial({ kind: 'move', id: item.id, from: item.location, to })}
      onClick={() => requests.send({ kind: 'place-gear', gearId: item.id, to, carriedRevision }, done)}>{label}</Button>

  function actions(item: GearView) {
    const { id, location: { kind } } = item, name = gearName(item.definitionId)
    const carry = kind !== 'inventory' && place(item, { kind: 'inventory' }, kind === 'equipped' ? 'Take off' : 'Remove from suit', `${name} moved to your inventory.`)
    if (isStabilizer(item)) return null
    if (!isSuit(item)) return <>{carry}{target && slots.filter(slot => fitted(target.id, slot)?.id !== id).map(slot =>
      place(item, { kind: 'installed', suitId: target.id, slot }, `Install in slot ${slot + 1}`, `${name} installed in slot ${slot + 1}.`))}</>
    if (kind === 'equipped') return carry
    if (!worn) return place(item, { kind: 'equipped' }, 'Wear suit', `${name} on.`)
    return <Button unavailable={!!blocked} disabledReason={denial({ kind: 'switch', id, from: item.location, equippedId: worn.id, unequipTo: { kind: 'inventory' } })}
      onClick={() => requests.send({ kind: 'switch-suit', gearId: id, wornId: worn.id, carriedRevision }, 'Suits switched. You carry the other one.')}>Switch to this suit</Button>
  }

  return <div className="expedition-ui online-panel equipment-panel"><EquipmentDialog open title={title} eyebrow={eyebrow} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <section aria-label="Worn suit"><h3>Worn spacesuit</h3>
      <p>{worn ? `${suitName(worn.id)} · ${durabilityText(worn.remaining)}${wholeHp(worn.remaining) ? '' : ' · nearly or fully destroyed'}` : 'No spacesuit worn · no protection'}</p>
      {worn && slots.map(slot => {
        const module = fitted(worn.id, slot)
        return <p key={slot}>Slot {slot + 1}: {module ? `${gearName(module.definitionId)} · ${GEAR_DEFINITIONS[module.definitionId]!.protection} HP/s · ${durabilityText(module.remaining)}` : 'Empty'}</p>
      })}
    </section>
    <p>Change gear while you stand inside a Scout. Worn gear does not use your carry weight. Store loose gear at Scout Storage.</p>
    {suits.length > 1 && <label>Suit that gets the modules<select value={target?.id} onChange={event => setSuitId(event.target.value)}>
      {suits.map(({ id, location, remaining }) => <option key={id} value={id}>{suitName(id)} · {location.kind === 'equipped' ? 'worn' : 'carried'} · {durabilityText(remaining)}</option>)}
    </select></label>}
    {!gear.length && <p>You have no gear.</p>}
    <ul className="gear-list" aria-label="Your gear">{gear.map(item => {
      const { id, definitionId, remaining, location } = item, definition = GEAR_DEFINITIONS[definitionId]!
      return <li key={id} data-gear-id={id}>
        <div className="gear-item-heading"><EquipmentIcon gear={item} /><strong>{isSuit(item) ? `${gearName(definitionId)} · ${suitName(id)}` : gearName(definitionId)}</strong></div>
        <p>{location.kind === 'installed' ? `In ${suitName(location.suitId)}, slot ${location.slot + 1}` : placeNames[location.kind]} · {definition.grams / 1000} kg{isSuit(item) ? '' : isStabilizer(item) ? ' · works from Scout Storage, on the hull of another Scout' : ` · ${definition.protection} HP/s protection in a worn suit`}</p>
        <Progress label="Condition" value={wholeHp(remaining)} max={1000} unit="HP" />
        <div className="gear-actions">{actions(item)}{location.kind === 'inventory' && <Button variant="secondary" unavailable={!!blocked}
          onClick={() => requests.send({ kind: 'drop-gear', gearId: id, carriedRevision }, `You dropped the ${gearName(definitionId)}.`)}>Drop</Button>}</div>
      </li>
    })}</ul>
    <section aria-label="Carried items"><h3>Carried items</h3>
      <p>What you drop lies where you stand. Anyone may take it, and after a while it disappears.</p>
      {items.length ? <ul className="online-stock">{items.map(([itemId, count]) =>
        <ItemQuantity key={itemId} itemId={itemId} count={count} most={count} verb="Drop" blocked={blocked}
          onChoose={dropped => requests.send({ kind: 'drop-items', itemId, count: dropped, carriedRevision }, `You dropped ${dropped} ${itemName(itemId)}.`)} />)}</ul>
        : <p>You carry no items.</p>}
    </section>
  </EquipmentDialog></div>
}
