import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { RESOURCE_CATALOG, WHOLE_ITEM_CATALOG } from '../../../core/src/crafting/catalog.ts'
import { GEAR_DEFINITIONS } from '../../../core/src/crafting/equipment.ts'
import { GATHERING_TOOL_ID, RATION_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import { applyGearCommand, type GearCommand } from '../../../core/src/crafting/gear-command.ts'
import { resourceInventoryUsage } from '../../../core/src/crafting/resourceInventory.ts'
import type { CargoView, GearPlace, GearView } from '../../../core/src/gameplay-network/protocol.ts'
import { formatCargoKilograms } from '../metricFormat.ts'
import { EquipmentIcon } from '../rendering/EquipmentIcon.tsx'
import { StatusMessage } from '../ui/Feedback.tsx'
import { BoxIcon, ShieldIcon, SuitIcon } from '../ui/icons.tsx'
import { itemIcon } from '../ui/itemIcons.tsx'
import { Capacity, Field, PanelColumn, PanelColumns, PanelRow, PanelRows, PanelSection } from '../ui/panels.tsx'
import { Button, EquipmentDialog } from '../ui/primitives.tsx'
import { denialOf, durabilityText, gearName, inventoryOf, isDestroyed, isStabilizer, isSuit, itemName, moduleName, wholeHp } from './cargo.ts'
import { protectionOutside } from './condition.ts'
import { emptySlot, emptySuit, EquippedGear, slots, ToolStatus } from './EquippedGear.tsx'
import { ItemGrid, type Tile } from './ItemGrid.tsx'
import { ItemQuantity } from './ItemQuantity.tsx'
import type { OwnState } from './panelServer.ts'
import { PanelFeedback, RetryAction, UnavailablePanel, usePanel, type OnlinePanelProps } from './usePanel.tsx'

const title = 'Equipment', eyebrow = 'Scout / Survival equipment'

/** What the load leaves no room for. */
const fullness = ({ grams, capacityGrams, slots, capacitySlots }: CargoView) => grams > capacityGrams || slots > capacitySlots ? 'Over the limit'
  : [grams === capacityGrams && 'Weight full', slots === capacitySlots && 'Slots full'].filter(Boolean).join(' · ')

/** Everything carried is on the left as tiles, and the equipped gear is on the right. What can be done with the chosen piece stands below it. */
export function OnlineEquipmentPanel({ requests, onClose, onCue }: OnlinePanelProps) {
  const state = usePanel({ requests, onCue })
  const [suitId, setSuitId] = useState(''), [selectedId, setSelectedId] = useState<string>()
  const { self, scout, blocked } = state, cargo = self?.cargo
  const root = useRef<HTMLDivElement>(null), details = useRef<HTMLDivElement>(null), acted = useRef<string>(undefined)
  // Changed gear moves to another place, and its button goes with it. The focus follows the piece, or returns to the dialog.
  useEffect(() => {
    if (acted.current === undefined || document.activeElement !== document.body) return
    const piece = cargo?.gear?.find(({ id }) => id === acted.current)
    const suit = piece?.location.kind === 'installed' ? piece.location.suitId : undefined
    const choices = new Map([...root.current!.querySelectorAll<HTMLElement>('[data-tile], [data-card]')].map(node => [node.dataset.tile ?? node.dataset.card, node]))
    // A module of a carried suit is found with its suit.
    const next = [piece?.id, suit].find(id => id !== undefined && choices.has(id))
    if (next) setSelectedId(next)
    const focus = choices.get(next) ?? root.current!.querySelector<HTMLElement>('dialog')
    focus?.focus()
    acted.current = undefined
  }, [cargo?.revision])
  useLayoutEffect(() => { details.current?.querySelector('li')?.scrollIntoView({ block: 'nearest' }) }, [selectedId])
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
  const tiles: readonly Tile[] = [
    ...items.map(([id, count]) => ({ id, count, label: itemName(id), name: itemName(id), icon: id === GATHERING_TOOL_ID ? <EquipmentIcon /> : itemIcon(id) })),
    ...loose.map(item => ({ id: item.id, count: 1, label: isSuit(item) ? `${gearName(item.definitionId)} · ${suitName(item.id)}` : gearName(item.definitionId),
      name: isSuit(item) ? suitName(item.id) : moduleName(item.definitionId), icon: <EquipmentIcon gear={item} />, condition: isSuit(item) && isDestroyed(item) ? 'Destroyed' : `${wholeHp(item.remaining)} HP` })),
  ]
  const selected = tiles.find(({ id }) => id === selectedId)
  const modules = slots.map(slot => fitted(worn?.id, slot))
  /** What is chosen on the right: worn gear, or an empty place for it. */
  const equipped = worn ? [worn, ...modules].find(item => item && item.id === selectedId) : undefined
  const vacant = worn ? slots.find(slot => !modules[slot] && emptySlot(slot) === selectedId) : selectedId === emptySuit ? 'suit' : undefined
  // What is gone does not come back chosen.
  if (selectedId && !selected && !equipped && vacant === undefined) setSelectedId(undefined)
  /** Core changes gear only there. */
  const elsewhere = !scout ? 'Stand inside a Scout to change gear.' : scout.posture !== 'standing' ? 'Stand up to change gear.' : undefined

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
    <Button key={label} variant={to.kind === 'inventory' ? 'secondary' : 'primary'} unavailable={!!blocked} disabledReason={elsewhere ?? denial({ kind: 'move', id: item.id, from: item.location, to })}
      onClick={() => send(item.id, { kind: 'place-gear', gearId: item.id, to, carriedRevision }, done)}>{label}</Button>

  const install = (item: GearView, suitId: string, slot: 0 | 1) =>
    place(item, { kind: 'installed', suitId, slot }, `Install in slot ${slot + 1}`, `${gearName(item.definitionId)} installed in slot ${slot + 1}.`)

  function actions(item: GearView) {
    const { id, location } = item, name = gearName(item.definitionId)
    if (isStabilizer(item)) return null
    if (!isSuit(item)) return <>
      {target && slots.filter(slot => location.kind !== 'installed' || location.suitId !== target.id || !fitted(target.id, slot)).map(slot =>
        install(item, target.id, slot))}
      {location.kind !== 'inventory' && place(item, { kind: 'inventory' }, 'Remove from suit', `${name} moved to your inventory.`)}
    </>
    if (location.kind === 'equipped') return place(item, { kind: 'inventory' }, 'Take off', `${name} moved to your inventory.`)
    if (!worn) return place(item, { kind: 'equipped' }, 'Wear suit', `${name} on.`)
    return <Button unavailable={!!blocked} disabledReason={elsewhere ?? denial({ kind: 'switch', id, from: location, equippedId: worn.id, unequipTo: { kind: 'inventory' } })}
      onClick={() => send(id, { kind: 'switch-suit', gearId: id, wornId: worn.id, carriedRevision }, 'Suits switched. You carry the other one.')}>Switch to this suit</Button>
  }

  /** One piece of gear as it is, with everything that can be done with it now, or only `offer`. */
  function row(item: GearView, where?: string, offer?: ReactNode) {
    const inUse = item === worn || item.location.kind === 'installed' && item.location.suitId === worn?.id
    const { id, definitionId, remaining, location } = item, { grams, protection } = GEAR_DEFINITIONS[definitionId]!
    const use = isSuit(item) ? undefined : isStabilizer(item) ? 'works from Scout Storage, on the hull of another Scout' : `${protection} HP/s protection${!inUse ? ' in a worn suit' : isDestroyed(worn!) ? ' once the suit is repaired' : ''}`
    const load = inUse ? grams : gear.reduce((sum, { definitionId, location }) => location.kind === 'installed' && location.suitId === id ? sum + GEAR_DEFINITIONS[definitionId]!.grams : sum, grams)
    const free = isSuit(item) && !inUse ? slots.filter(slot => !fitted(id, slot)).map(slot => slot + 1) : []
    const nearlyGone = isSuit(item) && !wholeHp(remaining) && (isDestroyed(item) ? 'destroyed' : 'less than 1 HP left')
    return <PanelRow key={id} data-gear-id={id} stacked icon={<EquipmentIcon gear={item} />} name={isSuit(item) ? `${gearName(definitionId)} · ${suitName(id)}` : gearName(definitionId)}
      detail={[where, nearlyGone, `${formatCargoKilograms(grams)} kg`, load > grams && `${formatCargoKilograms(load)} kg with its modules`, use, free.length > 0 && `${free.length > 1 ? 'slots' : 'slot'} ${free.join(' and ')} empty`].filter(Boolean).join(' · ')} value={durabilityText(remaining)}>
      {offer ?? actions(item)}
      {!offer && location.kind === 'inventory' && <Button variant="secondary" unavailable={!!blocked}
        onClick={() => send(id, { kind: 'drop-gear', gearId: id, carriedRevision }, `You dropped the ${gearName(definitionId)}.`)}>Drop</Button>}
    </PanelRow>
  }
  const inSlots = (suit: GearView) => slots.map(slot => {
    const module = fitted(suit.id, slot)
    return module && row(module, `Slot ${slot + 1} of ${suitName(suit.id)}`)
  })

  const piece = loose.find(({ id }) => id === selected?.id)
  /** The chosen tile with everything that is known of it and can be done with it. */
  function detail({ id, count, label }: Tile) {
    return <div ref={details} className="item-detail gear-rows" role="group" aria-label={`Selected: ${label}`}>
      {piece ? <>
        {suits.length > 1 && gear.some(item => item === piece ? !isSuit(item) && !isStabilizer(item) : item.location.kind === 'installed' && item.location.suitId === id) &&
          <Field label="Suit that gets the modules"><select value={target?.id} onChange={event => setSuitId(event.target.value)}>
            {suits.map(({ id, location, remaining }) => <option key={id} value={id}>{suitName(id)} · {location.kind === 'equipped' ? 'worn' : 'carried'} · {durabilityText(remaining)}</option>)}
          </select></Field>}
        <PanelRows label="Selected gear">{row(piece)}{isSuit(piece) && inSlots(piece)}</PanelRows>
      </> : <>
        <PanelRows label="Selected item"><ItemQuantity key={id} itemId={id} count={count} most={count} verb="Drop" blocked={blocked}
          onChoose={dropped => send('', { kind: 'drop-items', itemId: id, count: dropped, carriedRevision }, `You dropped ${dropped} ${itemName(id)}.`)} /></PanelRows>
        {WHOLE_ITEM_CATALOG[id] && WHOLE_ITEM_CATALOG[id].stackSize > 1 && <p>Up to {WHOLE_ITEM_CATALOG[id].stackSize} share one slot.</p>}
        {id === RATION_ID && <Button unavailable={!!state.closed} onClick={() => send('', { kind: 'eat', itemId: id, carriedRevision }, 'You ate a ration.')}>Eat 1 {itemName(id)}</Button>}
      </>}
      <p>Anyone may take what you drop, and after a while it disappears.</p>
    </div>
  }

  /** Carried gear that could take the chosen place. */
  const candidates = (label: string, list: readonly GearView[], offer: (item: GearView) => ReactNode) =>
    list.length > 0 && <PanelRows label={label}>{list.map(item => row(item, undefined, offer(item)))}</PanelRows>
  const spareSuits = loose.filter(isSuit), spareModules = loose.filter(item => !isSuit(item) && !isStabilizer(item))
  /** The same for worn gear, and what fits into an empty place. */
  function equippedDetail() {
    if (equipped) return <div ref={details} className="item-detail gear-rows" role="group" aria-label={`Selected: ${gearName(equipped.definitionId)}`}>
      <PanelRows label="Selected gear">{row(equipped, equipped === worn ? 'Worn' : `Slot ${modules.indexOf(equipped) + 1}`)}</PanelRows>
      {equipped === worn && candidates('Carried suits', spareSuits, actions)}
    </div>
    if (vacant === undefined) return null
    return <div ref={details} className="item-detail gear-rows" role="group" aria-label={vacant === 'suit' ? 'Selected: no suit' : `Selected: empty slot ${vacant + 1}`}>
      {vacant === 'suit' ? candidates('Carried suits', spareSuits, actions) || <p>You carry no spacesuit.</p>
        : candidates('Carried modules', spareModules, item => install(item, worn!.id, vacant)) || <p>You carry no loose module.</p>}
    </div>
  }

  return <div ref={root} className="expedition-ui online-panel"><EquipmentDialog wide open title={title} eyebrow={eyebrow} icon={<SuitIcon />} onDismiss={onClose}
    feedback={<PanelFeedback state={state} />} actions={<RetryAction requests={requests} state={state} />}>
    <PanelColumns>
      <PanelColumn>
        <PanelSection title="Inventory" icon={<BoxIcon />} status={fullness(cargo)}>
          <Capacity label="Carried weight" {...cargo} />
          {tiles.length ? <ItemGrid label="Carried items and gear" tiles={tiles} selected={selected?.id} onSelect={setSelectedId} /> : <p>You carry nothing.</p>}
          {selected ? detail(selected) : tiles.length > 0 && <p>Choose something to see what you can do with it.</p>}
        </PanelSection>
      </PanelColumn>
      <PanelColumn>
        <PanelSection title="Equipped gear" icon={<SuitIcon />}>
          {worn && isDestroyed(worn) && <StatusMessage priority="critical">This suit is destroyed, so its modules do not protect you. Take it off and repair it at the Gear Crafting Bench.</StatusMessage>}
          <EquippedGear worn={worn} suitName={worn ? suitName(worn.id) : ''} modules={modules} selected={selectedId} onSelect={setSelectedId} />
          {equippedDetail()}
          <ToolStatus held={!!self.gathering} carried={!!cargo.items[GATHERING_TOOL_ID]} />
        </PanelSection>
        <Outside climate={self.climate} cargo={cargo} />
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
